/**
 * @domain subdomain: Workflow Runs
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * An agent step of a workflow run (openspec durable-workflow-runs, D5 and D8):
 * a child thread in the checkout of the run's thread, on its owner's runner.
 * Its id is stored before the thread is created, so whatever moment the server
 * stops at, the step has one thread. An answer that does not have the step's
 * `output_format` goes back to the same agent, twice at most.
 */
import type { JsonObject } from '@funny/shared/json';
import { definedJsonFields } from '@funny/shared/json';
import { newThreadId } from '@funny/shared/thread-id';
import {
  checkOutput,
  outputCorrection,
  outputInstructions,
  type OutputFormat,
} from '@funny/workflows';
import {
  stepAgentOptions,
  type ActionResult,
  type MemberRequest,
  type SpawnAgentOpts,
} from '@funny/workflows/compiler';
import { and, eq } from 'drizzle-orm';
import { err, ok, type Result } from 'neverthrow';

import { db, dbGet } from '../../db/index.js';
import { messages, threads } from '../../db/schema.js';
import {
  FACTORY_RESUME_PROMPT,
  type InterruptionHooks,
  type ThreadOutcome,
} from '../thread-waits/thread-waits.js';
import { onceRunnerTakes, STOPPED, type StepHost } from './step-host.js';
import { stepWork, type StepWork } from './step-work.js';

/** How often an answer goes back to its agent before the step fails. */
const MAX_CORRECTIONS = 2;

export async function runAgentStep(host: StepHost, opts: SpawnAgentOpts): Promise<ActionResult> {
  const execution = opts.execution ?? opts.repairs;
  if (!execution) return { ok: false, error: 'This step has no execution to record its thread on' };
  const work = stepWork(execution, opts.repairs ? 'fixer' : 'try');
  const { failed } = work.current();
  if (failed !== undefined) return { ok: false, error: failed };

  const result = await answerOf(host, work, opts);
  if (work.signal.aborted) {
    if (!host.released()) await stopThread(host, work);
    return { ok: false, error: STOPPED };
  }
  if (result.isOk()) return result.value;
  await work.save({ failed: result.error });
  return { ok: false, error: result.error };
}

/** The step's branch stopped: so does its agent, and a resumed run starts another one. */
async function stopThread(host: StepHost, work: StepWork): Promise<void> {
  const { threadId } = work.current();
  if (threadId === undefined) return;
  await work.abandon();
  await host.runner.stopThread(host.run.userId, threadId);
}

/** The agent's answer, on the thread this step has or gets. */
async function answerOf(
  host: StepHost,
  work: StepWork,
  opts: SpawnAgentOpts,
): Promise<Result<ActionResult, string>> {
  const stepped = await stepThread(host, work, opts);
  if (stepped.isErr()) return err(stepped.error);
  const threadId = stepped.value;
  for (;;) {
    const answered = await nextAnswer(host, work, threadId);
    if (answered.isErr()) return err(answered.error);
    const output = answered.value;
    const metadata = { threadId };
    if (!opts.outputFormat) return ok({ ok: true, output, metadata });

    const check = checkOutput(opts.outputFormat, output);
    if (check.ok) return ok({ ok: true, output, json: check.json, metadata });
    const asked = await askCorrection(host, work, threadId, check.problem);
    if (asked.isErr()) return err(asked.error);
  }
}

/** What the agent says when its turn, or the correction it was sent, ends. */
async function nextAnswer(
  host: StepHost,
  work: StepWork,
  threadId: string,
): Promise<Result<string, string>> {
  const { correction } = work.current();
  if (correction) {
    const sent = await sendCorrection(host, work, threadId, correction);
    if (sent.isErr()) return err(sent.error);
  }
  const outcome = await host.waitThread(
    threadId,
    work.signal,
    correction,
    interruptions(host, work),
  );
  if (outcome.status !== 'completed') return err(await failureOf(host, threadId, outcome));
  return ok(outcome.output ?? '');
}

/** Store the correction to send next, or fail after the last one. */
async function askCorrection(
  host: StepHost,
  work: StepWork,
  threadId: string,
  problem: string,
): Promise<Result<void, string>> {
  const count = (work.current().correction?.count ?? 0) + 1;
  if (count > MAX_CORRECTIONS) {
    return err(`The agent's answer does not have the step's output format: ${problem}`);
  }
  const thread = await storedThread(threadId);
  await work.save({
    correction: {
      count,
      // Numbered, so two for the same problem are two messages.
      text: `${outputCorrection(problem)}\n\n(Correction ${count} of ${MAX_CORRECTIONS})`,
      completedAt: thread?.completedAt ?? null,
      sentAt: new Date(host.now()).toISOString(),
    },
  });
  return ok(undefined);
}

/** Why a thread that did not complete fails its step; one that never ends is stopped. */
async function failureOf(host: StepHost, threadId: string, outcome: ThreadOutcome) {
  if (outcome.status === 'stale') await host.runner.stopThread(host.run.userId, threadId);
  if (outcome.reason) return outcome.reason;
  return outcome.status === 'stopped' ? "The step's agent was stopped." : 'The agent failed.';
}

function interruptions(host: StepHost, work: StepWork): InterruptionHooks {
  const { userId } = host.run;
  return {
    resume: async (threadId) =>
      (await host.runner.followUp(userId, threadId, FACTORY_RESUME_PROMPT)).mapErr(
        (e) => e.message,
      ),
    waitingForRunner: (waiting) => host.waitingForRunner(work.key(), waiting),
    stop: async (threadId) => {
      await host.runner.stopThread(userId, threadId);
    },
  };
}

// ── The step's thread ───────────────────────────────────────

function storedThread(id: string) {
  return dbGet(
    db
      .select({
        mode: threads.mode,
        worktreePath: threads.worktreePath,
        completedAt: threads.completedAt,
      })
      .from(threads)
      .where(eq(threads.id, id)),
  );
}

/** The thread of this step: the one it started, or one whose id is stored before it is created. */
async function stepThread(
  host: StepHost,
  work: StepWork,
  opts: SpawnAgentOpts,
): Promise<Result<string, string>> {
  const { runner, run } = host;
  const threadId = work.current().threadId ?? newThreadId();
  if (work.current().threadId === undefined) await work.save({ threadId });
  else if (await storedThread(threadId)) return ok(threadId);

  const body = await threadBody(host, threadId, opts);
  if (body.isErr()) return err(body.error);
  // An earlier request may still land: whoever is second finds the id taken.
  const exists = async () => ((await storedThread(threadId)) ? ok(undefined) : undefined);
  const created = await onceRunnerTakes(
    host,
    work,
    () => runner.createThread(run.userId, body.value),
    exists,
  );
  if (created.isErr() && !(await exists())) return err(created.error);
  return ok(threadId);
}

/** The checkout of the run's thread: never the project's for a worktree thread, where the user edits. */
async function checkoutOf(threadId: string) {
  const thread = await storedThread(threadId);
  if (!thread) return err('The thread of this run no longer exists');
  if (thread.mode !== 'worktree') return ok({ mode: 'local' });
  const { worktreePath } = thread;
  return worktreePath
    ? ok({ mode: 'worktree', worktreePath })
    : err('The thread of this run has no worktree');
}

/** What the runner creates the step's thread from: the checkout and branch of the run's thread. */
async function threadBody(
  host: StepHost,
  id: string,
  opts: SpawnAgentOpts,
): Promise<Result<JsonObject, string>> {
  const { projectId, threadId, workflowName } = host.run;
  const agent = stepAgentOptions(opts);
  if (!agent.ok) return err(agent.error);
  const checkout = await checkoutOf(threadId);
  if (checkout.isErr()) return err(checkout.error);
  const step = opts.agent?.label ?? opts.stepId ?? 'agent';
  return ok(
    definedJsonFields({
      id,
      projectId,
      parentThreadId: threadId,
      title: `${workflowName}: ${step}`,
      ...checkout.value,
      source: 'automation',
      prompt: promptOf(opts, opts.outputFormat),
      ...agent.options,
    }),
  );
}

function promptOf(opts: SpawnAgentOpts, format: OutputFormat | undefined): string {
  return [
    opts.prompt,
    opts.context && `Context from previous step:\n${opts.context}`,
    ...(opts.memberRequests ?? []).map(requestText),
    format && outputInstructions(format),
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** What its owner wrote when they rejected a gate this step handles. */
const requestText = ({ gateId, text }: MemberRequest) =>
  `The user rejected the step "${gateId}" and asks:\n${text}`;

// ── Corrections ─────────────────────────────────────────────

/** Send the stored correction once, whatever happened before this server knew of it. */
async function sendCorrection(
  host: StepHost,
  work: StepWork,
  threadId: string,
  { text }: { text: string },
): Promise<Result<void, string>> {
  const arrived = async () =>
    (await dbGet(
      db
        .select({ id: messages.id })
        .from(messages)
        .where(
          and(
            eq(messages.threadId, threadId),
            eq(messages.role, 'user'),
            eq(messages.content, text),
          ),
        )
        .limit(1),
    ))
      ? ok(undefined)
      : undefined;
  return (
    (await arrived()) ??
    onceRunnerTakes(
      host,
      work,
      () => host.runner.followUp(host.run.userId, threadId, text),
      arrived,
    )
  );
}
