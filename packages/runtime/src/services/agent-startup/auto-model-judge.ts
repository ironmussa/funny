/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: supporting
 * @domain type: application-service
 * @domain layer: application
 * @domain depends: UtilityModel
 *
 * The judge of the automatic model (openspec `auto-model-routing`, D14): asks a
 * small model, with the owner's own account, how hard a message is. The server
 * decides with its answer; without one it uses its own means, so no failure here
 * stops a start.
 */
import { tmpdir } from 'node:os';

import type { AutoModelLevel } from '@funny/shared/contracts/auto-model';
import { judgeModelOf, type JudgeVerdict } from '@funny/shared/contracts/auto-model-judge';
import { errorMessage } from '@funny/shared/errors';

import { log } from '../../lib/logger.js';
import { metric, recordHistogram } from '../../lib/telemetry.js';
import type { RuntimeThreadRecord } from '../server-interfaces.js';
import { runsInSandbox } from '../thread-context.js';
import {
  describeUtilityModelError,
  loadUtilityModel,
  runUtilityGeneration,
} from '../utility-model.js';

/** The user waits for it. Claude Haiku answers in 1 to 2 s, its process start included. */
const JUDGE_TIMEOUT_MS = 3_000;

/** Raise it when the instructions change: the record of each turn says which ones judged it. */
const RUBRIC_VERSION = 'rubric-1';
const SYSTEM = 'You classify messages. Answer with one letter.';
const RUBRIC = `You route messages sent to a coding agent. Rate how much reasoning the task behind the message needs.
A: mechanical edit or command, no judgement.
B: ordinary development work: a normal feature, an understandable bug, tests, explaining code.
C: hard: bugs nobody can reproduce or explain, data that ends up wrong now and then, concurrency, system design, risky migrations, scale, security analysis, algorithms. Plain everyday words can hide a hard problem.
Message:`;
const LEVEL_OF = new Map<string, AutoModelLevel>([
  ['A', 'light'],
  ['B', 'mid'],
  ['C', 'frontier'],
]);

/** The level an answer names, or undefined when the model did something else. */
function levelOfAnswer(answer: string): AutoModelLevel | undefined {
  return LEVEL_OF.get(/^\W*([ABC])\b/.exec(answer)?.[1] ?? '');
}

type Outcome = 'judged' | 'unusable' | 'failed';

async function ask(
  text: string,
  thread: RuntimeThreadRecord,
): Promise<{ outcome: Outcome; verdict?: JudgeVerdict; model: string } | undefined> {
  const { userId } = thread;
  // A sandbox has its agent's Claude and nothing else of the owner's.
  const setting = judgeModelOf(runsInSandbox(thread) ? null : await loadUtilityModel(userId));
  if (!setting) return undefined;
  const model = `${setting.provider}:${setting.model}`;
  const startedAt = performance.now();
  const answer = await runUtilityGeneration({
    setting,
    userId,
    cwd: tmpdir(),
    system: SYSTEM,
    prompt: `${RUBRIC}\n<<<\n${text}\n>>>\nAnswer with one letter: A, B or C.`,
    timeoutMs: JUDGE_TIMEOUT_MS,
  });
  if (answer.isErr()) throw new Error(describeUtilityModelError(answer.error));
  const level = levelOfAnswer(answer.value);
  if (!level) return { outcome: 'unusable', model };
  const durationMs = Math.round(performance.now() - startedAt);
  return {
    outcome: 'judged',
    model,
    verdict: { level, model, version: RUBRIC_VERSION, durationMs },
  };
}

/** How hard the message `text` is, or undefined when no model said so in time. Never rejects. */
export async function judgeMessage(
  text: string,
  thread: RuntimeThreadRecord | undefined,
): Promise<JudgeVerdict | undefined> {
  if (!thread?.userId) return undefined;
  const startedAt = performance.now();
  let outcome: Outcome = 'failed';
  try {
    const asked = await ask(text, thread);
    if (!asked) return undefined;
    outcome = asked.outcome;
    if (outcome === 'unusable') {
      log.warn('The judge of the automatic model gave no level', {
        namespace: 'auto-model',
        threadId: thread.id,
        model: asked.model,
      });
    }
    return asked.verdict;
  } catch (error) {
    log.warn('The judge of the automatic model did not answer', {
      namespace: 'auto-model',
      threadId: thread.id,
      error: errorMessage(error),
    });
    return undefined;
  } finally {
    metric('agent.auto_model.judge', 1, { unit: '1', type: 'sum', attributes: { outcome } });
    recordHistogram('agent.auto_model.judge_ms', performance.now() - startedAt, {
      unit: 'ms',
      attributes: { outcome },
    });
  }
}
