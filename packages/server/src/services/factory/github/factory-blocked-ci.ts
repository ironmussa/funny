/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: application-service
 * @domain layer: application
 *
 * Runs parked at CI that a GitHub limit kept from running (Actions budget,
 * artifact storage, billing: `wait_ci`'s `blocked` verdict with a cause) come
 * back on their own. No code change fixes those checks, and GitHub does not
 * run them again once the limit is lifted, so the watcher does, on each tick:
 *
 * - it re-runs the failed jobs of the blocked checks on GitHub, right after the
 *   run parked and then every `RERUN_INTERVAL_MS` while they stay blocked;
 * - once the checks on the commit CI looked at have a verdict again (green,
 *   red, or none), it retries the run, which resumes at its CI step on that
 *   commit (`resumeBlockedCi`): green goes on to merge, red to the flow's fix
 *   loop like any failing check.
 *
 * A run whose pull request head moved since, or whose checks were blocked for
 * another reason (a commit status in `error`, a check waiting for approval),
 * stays for a person, as before.
 */

import type { CiState, FailingCheck } from '@funny/core/github-app';
import { ciBlockedCausesIn, ciBlockedCommitIn } from '@funny/shared/ci-blocked-cause';

/** How long the watcher waits between two re-runs of checks that are still blocked. */
export const RERUN_INTERVAL_MS = 15 * 60 * 1000;

/** What the watcher does about one parked run this tick. */
export type BlockedCiStep =
  /** Not a run this recovery is for: left for a person. */
  | { kind: 'skip' }
  /** The re-run checks are still running, or the last re-run was too recent. */
  | { kind: 'wait' }
  /** Re-run the failed jobs of these checks. */
  | { kind: 'rerun'; checks: FailingCheck[] }
  /** The checks have a verdict again: retry the run at its CI step. */
  | { kind: 'resume' };

/**
 * Whether `reason` (a parked run's failure reason) is CI blocked only by
 * GitHub limits, and the commit it checked; null otherwise.
 */
export function blockedByGithubLimit(reason: string | null): { commit: string } | null {
  if (!reason) return null;
  const causes = ciBlockedCausesIn(reason);
  const commit = ciBlockedCommitIn(reason);
  return causes && causes.length > 0 && commit ? { commit } : null;
}

/** Whether `head` is the commit `checked` names (a full or abbreviated sha). */
const sameCommit = (head: string, checked: string) => head === checked || head.startsWith(checked);

/**
 * How long a blocked run's checks are left unread between looks. A look reads
 * every failing check's job, log and annotations; read every minute for a
 * dozen runs an exhausted Actions budget had parked, it spent the
 * installation's 5,000 GitHub calls an hour. A lifted limit is not urgent.
 */
export const BLOCKED_CI_LOOK_MS = 10 * 60 * 1000;

/**
 * Whether a parked run's checks are worth reading now (pure): only for a run a
 * GitHub limit blocked, whose pull request is still at the blocked commit (a
 * push since is a person's retry), and not looked at within `lookMs`.
 */
export function blockedCiReadDue(input: {
  reason: string | null;
  head: string;
  lastLookAt: number | null;
  now: number;
  lookMs: number;
}): boolean {
  const blocked = blockedByGithubLimit(input.reason);
  if (!blocked || !sameCommit(input.head, blocked.commit)) return false;
  return input.lastLookAt === null || input.now - input.lastLookAt >= input.lookMs;
}

export interface BlockedCiInput {
  /** The parked run's failure reason. */
  reason: string | null;
  /** The pull request's head commit now. */
  head: string;
  /** The pull request's checks now. */
  ci: CiState;
  /** When this run's checks were last re-run (ms), or null. */
  lastRerunAt: number | null;
  now: number;
}

/** The step for one parked run (pure). */
export function nextBlockedCiStep(input: BlockedCiInput): BlockedCiStep {
  const blocked = blockedByGithubLimit(input.reason);
  // A push since CI looked needs its review and its proof again: a person retries.
  if (!blocked || !sameCommit(input.head, blocked.commit)) return { kind: 'skip' };
  const { ci } = input;
  switch (ci.kind) {
    case 'pending':
      return { kind: 'wait' };
    case 'blocked': {
      // Blocked for a reason no re-run lifts (a status in error): a person.
      if (ci.checks.some((check) => !check.cause)) return { kind: 'skip' };
      const due = input.lastRerunAt === null || input.now - input.lastRerunAt >= RERUN_INTERVAL_MS;
      return due ? { kind: 'rerun', checks: ci.checks } : { kind: 'wait' };
    }
    default:
      // green, none, failing or conflict: the CI step decides again.
      return { kind: 'resume' };
  }
}
