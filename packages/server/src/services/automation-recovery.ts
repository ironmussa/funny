/**
 * What an automation's owner can do about a run that failed: run it again, or
 * open the issues it could not open. Both are decided from the stored runs, so
 * two clicks, or a click while the schedule started one, never do the work twice.
 *
 * @domain subdomain: Automation
 * @domain type: app-service
 * @domain layer: application
 */

import { err, ok, type Result } from 'neverthrow';

import type * as schema from '../db/schema.js';
import { runsWithUndecidedFindings } from './automation-findings-store.js';
import * as automationRepo from './automation-repository.js';
import { retryRunIssues } from './automation-runs.js';
import { automationIssueDeps, runAutomation, runInProgress } from './automation-scheduler.js';

type Automation = typeof schema.automations.$inferSelect;
type Run = typeof schema.automationRuns.$inferSelect;

export interface RecoveryRefusal {
  status: number;
  message: string;
}

/** The run to show: a new one, or the one that was already going on. */
export interface RunToFollow {
  runId: string;
  /** Absent while its check runs: its thread may go with it. */
  threadId?: string;
  inProgress: boolean;
}

const refuse = (message: string): Result<never, RecoveryRefusal> => err({ status: 409, message });

/** The runs being started by a click: their row is stored only once their thread exists. */
const starting = new Map<string, Promise<Result<RunToFollow, RecoveryRefusal>>>();

async function followOrStart(
  automation: Automation,
): Promise<Result<RunToFollow, RecoveryRefusal>> {
  const active = await runInProgress(automation.id);
  if (active) {
    const threadId = active.status === 'checking' ? undefined : (active.threadId ?? undefined);
    return ok({ runId: active.id, threadId, inProgress: true });
  }
  const started = await runAutomation(automation);
  return started
    .map(({ runId, threadId }) => ({ runId, threadId, inProgress: false }))
    .mapErr(({ status, message }) => ({ status, message }));
}

/**
 * Run the automation of a failed run again, unless a run of it is in progress:
 * then that one is the answer. The failed run counts as reviewed; it still
 * waits for review when nothing could start.
 */
export async function runAgain(
  automation: Automation,
  run: Run,
): Promise<Result<RunToFollow, RecoveryRefusal>> {
  if (run.status !== 'failed') return refuse('This run did not fail');
  const already = starting.get(automation.id);
  const start = already ?? followOrStart(automation).finally(() => starting.delete(automation.id));
  if (!already) starting.set(automation.id, start);
  const followed = await start;
  if (followed.isErr()) return err(followed.error);
  await automationRepo.markRunReviewed(run.id);
  return ok(already ? { ...followed.value, inProgress: true } : followed.value);
}

/** Open the issues a failed run left without opening. `finished` settles when it ended again. */
export async function retryIssues(
  automation: Automation,
  run: Run & { threadId: string },
): Promise<Result<{ finished: Promise<void> }, RecoveryRefusal>> {
  if (run.status !== 'failed' || run.failureCause !== 'issues') {
    return refuse('This run has no issues to open again');
  }
  // It may be about to take the same findings.
  if (await runInProgress(automation.id)) {
    return refuse('A run of this automation is still in progress');
  }
  if (!(await runsWithUndecidedFindings([run.id])).has(run.id)) {
    return refuse('Its findings already have an issue, or a later run has them');
  }
  const retried = await retryRunIssues(automation, run, automationIssueDeps());
  return retried ? ok(retried) : refuse('Its issues are already being opened');
}
