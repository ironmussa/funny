/**
 * @domain subdomain: Workflow Runs
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * A command, commit, push or pull request of a workflow run (openspec
 * durable-workflow-runs, D5): started once on the owner's runner under a key,
 * then read until it ends. A key the runner does not know any more has an
 * unknown outcome: the step fails, and is not started again by itself.
 */
import type {
  WorkflowStepAction,
  WorkflowStepAnswer,
  WorkflowStepResult,
} from '@funny/shared/contracts/workflow-steps';
import { definedJsonFields } from '@funny/shared/json';
import type { ActionExecution, ActionResult } from '@funny/workflows/compiler';
import { err, ok, type Result } from 'neverthrow';

import { onceRunnerTakes, pause, STOPPED, type StepHost } from './step-host.js';
import { stepWork, type StepWork } from './step-work.js';

const POLL_MS = 1_000;

export const OUTCOME_UNKNOWN =
  'The runner restarted during this step, so its outcome is unknown. Check what it did, then resume the run to do it again.';

export async function runRunnerStep(
  host: StepHost,
  execution: ActionExecution | undefined,
  action: WorkflowStepAction,
): Promise<ActionResult> {
  if (!execution) return { ok: false, error: 'This step has no execution to record it on' };
  const work = stepWork(execution, 'try');
  const { failed } = work.current();
  if (failed !== undefined) return { ok: false, error: failed };

  const result = await resultOf(host, work, action);
  if (work.signal.aborted) {
    if (!host.released()) await stopStep(host, work);
    return { ok: false, error: STOPPED };
  }
  if (result.isOk() && result.value.ok) {
    const { output, sha } = result.value;
    return { ok: true, output, metadata: definedJsonFields({ sha }) };
  }
  const error = result.isErr() ? result.error : (result.value.error ?? 'The step failed');
  await work.save({ failed: error });
  return { ok: false, error };
}

async function stopStep(host: StepHost, work: StepWork): Promise<void> {
  if (!work.current().asked) return;
  const key = work.key();
  await work.abandon();
  await host.runner.stopStep(host.run.userId, host.run.threadId, key);
}

type Answered = Result<WorkflowStepAnswer | null, string>;

async function resultOf(
  host: StepHost,
  work: StepWork,
  action: WorkflowStepAction,
): Promise<Result<WorkflowStepResult, string>> {
  const { runner, run } = host;
  const key = work.key();
  const read = (settle: Parameters<typeof onceRunnerTakes<WorkflowStepAnswer | null>>[3]) =>
    onceRunnerTakes(host, work, () => runner.readStep(run.userId, run.threadId, key), settle);

  while (!work.current().asked) {
    // Reach the runner before the step counts as asked for: an unreachable one started nothing.
    const reached: Answered = await read(async () => undefined);
    if (reached.isErr()) return err(reached.error);
    const refused = await askOnce(host, work, key, action);
    if (refused !== undefined) return err(refused);
  }
  for (;;) {
    // An answer lost on the way was only a read.
    const answer: Answered = await read(async (kind) =>
      kind === 'unsure' ? ok({ state: 'running' }) : undefined,
    );
    if (answer.isErr()) return err(answer.error);
    if (answer.value === null) return err(OUTCOME_UNKNOWN);
    if (answer.value.state === 'done') return ok(answer.value.result);
    await pause(host.retryMs ?? POLL_MS, work.signal);
    if (work.signal.aborted) return err(STOPPED);
  }
}

/** Ask for the step, stored first; answers why the runner refused it. */
async function askOnce(
  { runner, run }: StepHost,
  work: StepWork,
  key: string,
  action: WorkflowStepAction,
): Promise<string | undefined> {
  await work.save({ asked: true });
  const started = await runner.startStep(run.userId, run.threadId, key, toStart(work, action));
  if (started.isOk()) return undefined;
  if (started.error.kind === 'refused') return started.error.message;
  // It left between the two requests, and this one never reached it.
  if (started.error.kind === 'away') await work.save({ asked: undefined });
  return undefined;
}

/** A commit or pull request whose earlier outcome was lost may be there: the runner looks. */
function toStart(work: StepWork, action: WorkflowStepAction): WorkflowStepAction {
  const leavesAMark = action.kind === 'commit' || action.kind === 'pull-request';
  return leavesAMark && work.startedBefore() ? { ...action, again: true } : action;
}
