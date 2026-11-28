/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Where a retry starts a parked run again. By default the steps after the
 * implement step run again: a run that parked at CI usually got fix commits
 * from the fix loop, so its review and its proof are for an older commit than
 * the one it would merge.
 *
 * A run whose CI could not run (a GitHub limit, a status whose service
 * failed: the `blocked` verdict) changed nothing in the code. While its pull
 * request's head is still the commit that CI checked, its retry resumes at CI:
 * the run's journal is kept, so the steps that succeeded (integrate, proof,
 * review) are not run again, and only the failed CI step is.
 */

import { ciBlockedCommitIn } from '@funny/shared/ci-blocked-cause';

import type { FactoryRunView } from './factory-runs.js';

export type RetryRun = Pick<FactoryRunView, 'state' | 'failureReason' | 'prUrl' | 'threadIds'>;

/** The head commit of the run's pull request now, or null when GitHub cannot say. */
export type ReadPullHead<R extends RetryRun = RetryRun> = (run: R) => Promise<string | null>;

/**
 * Whether the retry of `run` resumes at its failed CI step. `kept` is what a
 * retry keeps by default: without the implement thread's checkout (gone, or on
 * another branch) the run starts over from it, as any retry does.
 */
export async function retryResumesAtCi<R extends RetryRun>(
  run: R,
  kept: readonly string[],
  readPullHead: ReadPullHead<R>,
): Promise<boolean> {
  if (run.state !== 'waiting_human' || !run.failureReason || !run.prUrl) return false;
  const checked = ciBlockedCommitIn(run.failureReason);
  if (!checked) return false;
  const implement = run.threadIds[0];
  if (!implement || !kept.includes(implement)) return false;
  const head = await readPullHead(run);
  // A push since CI looked (a person's, or a rebase) needs its review and proof again.
  return head !== null && (head === checked || head.startsWith(checked));
}
