/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * The automatic model (openspec `auto-model-routing`): chooses the provider and
 * model of one turn, from what the runner's judge said of the message, else the
 * local classifier. It always answers. When nobody can judge, the turn runs on
 * the thread's previous level, or on the strongest one.
 */
import {
  canRunChoice,
  DEFAULT_AUTO_MODEL_LEVELS,
  type AutoModelLevel,
  type AutoModelLevels,
  type ModelChoice,
} from '@funny/shared/contracts/auto-model';
import { isContinuation, type JudgeVerdict } from '@funny/shared/contracts/auto-model-judge';
import { errorMessage } from '@funny/shared/errors';
import { DEFAULT_PROVIDER } from '@funny/shared/models';
import { err, ok, type Result } from 'neverthrow';

import { log } from '../../lib/logger.js';
import { metric, recordHistogram } from '../../lib/telemetry.js';
import type { RouterEngine } from './engine.js';
import { toRoutingMessages, type RecentCall, type RoutedThread } from './history.js';
import { CLASSIFIER_VERSION, isStuck, judgedLevel, modelOfLevel, notBelow } from './policy.js';
import type { ChoiceReason, Judgement, LoggedTurn, NewTurn } from './turn-log.js';

/**
 * Below the 5 s the runner waits (`agent-startup/auto-model.ts`): past this it
 * may have started another model, so a later choice must not be recorded.
 */
const DECISION_MS = 4_000;

/** What the runner asks at the start of a turn. */
export interface ThreadModelRequest {
  threadId: string;
  prompt: string;
  providers: readonly string[];
  unavailableModels: readonly string[];
  /** The start goes on with the last turn: a steer, an approved call, a replay. */
  sameTurn: boolean;
  /** What the runner's judge said of the message, when it answered in time. */
  verdict?: JudgeVerdict;
}

export interface Routed extends ModelChoice {
  /** The message the choice was put on, to show it there. */
  messageId: string | null;
  /** Absent for a start that goes on with a turn. */
  level?: AutoModelLevel;
}

export interface ModelRouterDeps {
  /** Null on a server without the router's files. */
  engine(): RouterEngine | null;
  thread(threadId: string): Promise<RoutedThread | undefined>;
  levels(userId: string): Promise<AutoModelLevels>;
  previousLevel(
    threadId: string,
    levels: AutoModelLevels,
    provider: string,
  ): Promise<AutoModelLevel | undefined>;
  lastTurn(threadId: string): Promise<LoggedTurn | undefined>;
  recentToolCalls(threadId: string): Promise<RecentCall[]>;
  recordModel(threadId: string, model: string): Promise<string | null>;
  startTurn(turn: NewTurn): Promise<void>;
}

interface Judged extends Partial<Judgement> {
  level: AutoModelLevel;
  reason: ChoiceReason;
}

/** What the runner's judge said, else what the server's own classifier says. */
async function judgement(
  deps: ModelRouterDeps,
  { threadId, prompt, verdict }: ThreadModelRequest,
  calls: readonly RecentCall[],
): Promise<Result<Judgement, 'not-installed' | 'engine-failed'>> {
  if (verdict) {
    return ok({
      judgeModel: verdict.model,
      judgeVersion: verdict.version,
      judgeLevel: verdict.level,
      judgeMs: verdict.durationMs,
    });
  }
  const engine = deps.engine();
  if (!engine) return err('not-installed');
  const startedAt = performance.now();
  const answer = await engine.route({ prompt, messages: toRoutingMessages(calls, prompt) });
  if (answer.isErr()) {
    log.warn('Model router gave no answer', {
      namespace: 'model-router',
      threadId,
      failure: answer.error,
    });
    return err('engine-failed');
  }
  return ok({
    judgeModel: 'local-classifier',
    judgeVersion: CLASSIFIER_VERSION,
    judgeLevel: judgedLevel(prompt, answer.value),
    judgeMs: Math.round(performance.now() - startedAt),
    difficulty: answer.value.difficulty,
  });
}

async function judge(
  deps: ModelRouterDeps,
  request: ThreadModelRequest,
  previous: AutoModelLevel | undefined,
): Promise<Judged> {
  if (isContinuation(request.prompt)) return { level: previous ?? 'mid', reason: 'continuation' };
  // It never moves down, so there is nothing to ask.
  if (previous === 'frontier') return { level: previous, reason: 'on-top' };
  const calls = await deps.recentToolCalls(request.threadId);
  const said = await judgement(deps, request, calls);
  if (isStuck(calls)) return { ...said.unwrapOr({}), level: 'frontier', reason: 'stuck' };
  if (said.isErr()) return { level: previous ?? 'frontier', reason: said.error };
  return { ...said.value, level: notBelow(previous, said.value.judgeLevel), reason: 'judged' };
}

/** Record the turn. Its model is already on the message: a failure here must not change it. */
async function logTurn(deps: ModelRouterDeps, turn: NewTurn): Promise<void> {
  try {
    await deps.startTurn(turn);
  } catch (error) {
    log.error('Failed to record a routed turn', {
      namespace: 'model-router',
      threadId: turn.threadId,
      error: errorMessage(error),
    });
  }
}

/**
 * The provider and model this turn of the thread runs on. Rejects when the
 * runner can start none, or when the choice came too late for it.
 */
export async function routeTurn(
  deps: ModelRouterDeps,
  request: ThreadModelRequest,
  decisionMs = DECISION_MS,
): Promise<Routed> {
  const startedAt = performance.now();
  const { threadId } = request;
  if (request.sameTurn) {
    const last = await deps.lastTurn(threadId);
    if (last && canRunChoice(last, request)) {
      return { provider: last.provider, model: last.model, messageId: null };
    }
  }

  const thread = await deps.thread(threadId);
  const levels = thread ? await deps.levels(thread.userId) : DEFAULT_AUTO_MODEL_LEVELS;
  const current = thread?.provider ?? DEFAULT_PROVIDER;
  const previous = await deps.previousLevel(threadId, levels, current);
  const judged = await judge(deps, request, previous);
  const choice = modelOfLevel(judged.level, levels, {
    providers: request.providers,
    unavailableModels: request.unavailableModels,
    current,
  });
  if (!choice) throw new Error('The runner can start no model for this turn');
  if (performance.now() - startedAt > decisionMs) {
    throw new Error('The model was chosen too late for the runner');
  }
  const messageId = await deps.recordModel(threadId, choice.model);
  if (thread) {
    await logTurn(deps, {
      threadId,
      messageId,
      userId: thread.userId,
      costBefore: thread.cost,
      previousLevel: previous,
      ...judged,
      ...choice,
    });
  }

  const durationMs = performance.now() - startedAt;
  // Never the prompt.
  log.info('Automatic model chosen', {
    namespace: 'model-router',
    threadId,
    ...choice,
    ...judged,
    durationMs,
  });
  const { reason, level, judgeModel } = judged;
  metric('model_router.choices', 1, {
    unit: '1',
    type: 'sum',
    attributes: { ...choice, level, reason, judge: judgeModel ?? 'none' },
  });
  recordHistogram('model_router.duration', durationMs, { unit: 'ms', attributes: { reason } });
  return { ...choice, messageId, level };
}
