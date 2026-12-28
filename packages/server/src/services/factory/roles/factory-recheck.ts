/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Whether a red base branch is a flaky failure (openspec
 * factory-flaky-base-recheck, D2). Its failed checks were run again; this
 * reads the answer from the red commit, which may no longer be the branch's
 * head. Pure: the sentinel reads the host and acts on the answer.
 */

import type { CiState, FailingCheck } from '../host/index.js';
import type { FactoryRecheck } from './factory-incidents.js';

/** A re-run with no answer after this long is given up on. */
export const RECHECK_LIMIT_MS = 60 * 60 * 1000;

export type RecheckStep =
  /** No answer yet. */
  | { kind: 'wait' }
  /** Every check of the red commit passes now. */
  | { kind: 'flaky' }
  /** The branch is green at another commit, whatever the re-run says. */
  | { kind: 'recovered' }
  /**
   * The failure is real: a job failed again on the red commit, or the re-run
   * gave no answer (`unanswered`) and the branch's head is red.
   */
  | { kind: 'confirmed'; unanswered: boolean };

export interface RecheckInput {
  recheck: FactoryRecheck;
  /** The red commit's checks now, or null when they cannot be read. */
  commitCi: CiState | null;
  /** The checks of the commit the branch is at now (the same ones while it has not moved). */
  headCi: CiState;
  /** Epoch ms. */
  now: number;
}

/**
 * The failures the re-run gave. The host may answer the first failure for a
 * while after it accepts a re-run: a check counts only when its page, which
 * names the job, is not one of the stored ones.
 */
function newFailures(commitCi: CiState | null, recheck: FactoryRecheck): FailingCheck[] {
  if (commitCi?.kind !== 'failing' && commitCi?.kind !== 'blocked') return [];
  const first = new Set(recheck.checks.map((check) => check.url));
  return commitCi.checks.filter((check) => !first.has(check.url ?? null));
}

/** What the red commit says of the re-run. */
function answerOf(
  commitCi: CiState | null,
  recheck: FactoryRecheck,
): 'passed' | 'failed' | 'cancelled' | 'none' {
  if (commitCi?.kind === 'green') return 'passed';
  const again = newFailures(commitCi, recheck);
  if (again.length === 0) return 'none';
  // Cancelled by a newer push, or kept from running by a limit: it says nothing of the code.
  const ran = commitCi?.kind === 'failing' && again.some((c) => c.conclusion !== 'cancelled');
  return ran ? 'failed' : 'cancelled';
}

export function nextRecheckStep({ recheck, commitCi, headCi, now }: RecheckInput): RecheckStep {
  const answer = answerOf(commitCi, recheck);
  if (answer === 'passed') return { kind: 'flaky' };
  const expired = now - Date.parse(recheck.askedAt) > RECHECK_LIMIT_MS;
  const unanswered = answer === 'cancelled' || expired;
  if (headCi.kind === 'green') {
    // Nothing is broken any more. The answer is still waited for when nothing
    // waits on it: it says whether the test is flaky.
    return recheck.holds || unanswered || answer === 'failed'
      ? { kind: 'recovered' }
      : { kind: 'wait' };
  }
  if (answer === 'failed') return { kind: 'confirmed', unanswered: false };
  if (!unanswered) return { kind: 'wait' };
  // The head decides: its checks run, or have not reported yet.
  const running = headCi.kind === 'pending' || headCi.kind === 'none';
  return running && !expired ? { kind: 'wait' } : { kind: 'confirmed', unanswered: true };
}
