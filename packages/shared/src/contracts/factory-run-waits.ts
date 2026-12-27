/**
 * What an admitted factory run is waiting for, decided once on the server
 * from the stored run and sent with the run view as `activeWait` (openspec
 * factory-run-waits, beside factory-run-vocabulary). The board words it on the card's state chip; it
 * never works it out again from `state`, `currentStep` or `reviews`.
 * Browser-safe.
 *
 * A sibling of `factory-run-vocabulary.ts` rather than a part of it: it reads
 * the review gate (`reviewAllowsMerge`) of `factory.ts`, which re-exports the
 * vocabulary.
 */

import { z } from 'zod';

import {
  isFactoryRunAwaitingApproval,
  isFactoryRunInFlight,
  type FactoryRunOfferInput,
} from './factory-run-vocabulary.js';
import {
  approvalGapFor,
  MERGE_STAGE,
  reviewAllowsMerge,
  type FactoryAutoMerge,
  type FactoryMergeApproval,
  type FactoryReviewVerdict,
  type FactoryStackedOn,
} from './factory.js';

/**
 * The checks cannot be read now: GitHub refused for its API rate limit
 * (`resetAt`: when it resets, ISO time, or null when GitHub did not say), or
 * failed to answer. The step looks again until its own timeout.
 */
const githubWaitSchema = z.object({
  kind: z.literal('github'),
  cause: z.enum(['rate-limited', 'transient']),
  resetAt: z.string().nullable(),
});
export type FactoryGithubWait = z.infer<typeof githubWaitSchema>;

/**
 * What stands between the run and its merge, as its flow records it on the
 * run (`factory_runs.merge_wait`). `blocker`, while the run is `waiting_ci`:
 * its checks passed and it waits for the run it is stacked on to merge. The
 * others are the merge step's own wait, while the run is `merging`:
 * - `ci`: it waits for the pull request's checks, of a head it brought up to
 *   date with its base or that GitHub reported still running at the merge;
 *   `pendingChecks` are the ones still running;
 * - `queue`: the pull request is in GitHub's merge queue, at `position` (1 is
 *   next), or null when GitHub gave none;
 * - `github`: the checks cannot be read now (`FactoryGithubWait`). The one kind
 *   recorded outside the merge too, while the run is `waiting_ci`.
 */
export const factoryMergeWaitSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ci'), pendingChecks: z.array(z.string()) }),
  z.object({ kind: z.literal('blocker') }),
  z.object({ kind: z.literal('queue'), position: z.number().int().nullable() }),
  githubWaitSchema,
]);
export type FactoryMergeWait = z.infer<typeof factoryMergeWaitSchema>;

/** What an admitted run waits for, as the board's state chip says it. */
export type FactoryRunWait =
  /** Its checks passed; it goes on once the run of `issue`, which it is stacked on, merged. */
  | { kind: 'blocker'; issue: number }
  /**
   * Its review passed and it is at `merge`, waiting for its repository's merge
   * lane (one merge at a time per repository and base). `behindIssue`: the
   * issue of the run that holds the lane, or null when it is not a run's (a
   * lane's sync) or not known.
   */
  | { kind: 'merge-lane'; behindIssue: number | null }
  /**
   * Its head is high risk and no member approved merging it. `lane`: it is
   * still queued for the merge lane (behind `behindIssue`), so it is not held
   * for the approval yet and the approval is not offered; null once it is held.
   */
  | { kind: 'needs-approval'; lane: { behindIssue: number | null } | null }
  /** Merging, waiting for the pull request's checks (after the lane updated the branch, or still running). */
  | { kind: 'merging-ci'; pendingChecks: string[] }
  /** Merging through GitHub's merge queue, at `position` (null: GitHub gave none). */
  | { kind: 'merge-queue'; position: number | null }
  /** At `wait_ci` or merging, and GitHub refuses or fails the reads of its checks. */
  | FactoryGithubWait;

export type FactoryRunWaitKind = FactoryRunWait['kind'];

/** What `factoryRunActiveWait` reads of a run. */
export interface FactoryRunWaitInput extends FactoryRunOfferInput {
  currentStep: string | null;
  reviews: readonly FactoryReviewVerdict[];
  mergeApproval: FactoryMergeApproval | null;
  /** The run it is stacked on; absent or null when it is not stacked. */
  stackedOn?: Pick<FactoryStackedOn, 'issueNumber' | 'retargeted'> | null;
  /** What its flow, or a CI read GitHub refused, recorded; absent or null on rows from before it did. */
  mergeWait?: FactoryMergeWait | null;
  /**
   * The auto-merge policy its flow runs with, `.funny/factory.yaml` applied
   * (what its merge gate reads); absent or null before its flow recorded it.
   */
  autoMerge?: FactoryAutoMerge | null;
}

/** What it needs besides the run, which the server reads elsewhere. */
export interface FactoryRunWaitContext {
  /**
   * The run is queued for its repository's merge lane (it waits for the
   * slot), held by the run of `holderIssue`; null when it is not waiting for it.
   */
  mergeLane: { holderIssue: number | null } | null;
}

/** No lane wait known: what a reader without the lane's state passes. */
export const NO_FACTORY_RUN_WAIT_CONTEXT: FactoryRunWaitContext = { mergeLane: null };

/** The pull request's head as the run knows it: its last classified commit, else its last reviewed one. */
function headOf(run: FactoryRunWaitInput): string | null {
  return run.risk?.headSha ?? run.reviews.at(-1)?.sha ?? null;
}

/** Whether the review of the run's head commit allows a merge. */
function headReviewPassed(run: FactoryRunWaitInput): boolean {
  const head = headOf(run);
  const review = head ? run.reviews.find((one) => one.sha === head) : undefined;
  return review !== undefined && reviewAllowsMerge(review);
}

/**
 * The head is classified high risk and no member's approval covers it. An
 * approval of another commit may still be moved to the head when the merge
 * gate looks (a base merge, a small adjustment): only one the gate already
 * found not to cover it (its recorded gap) counts as missing.
 */
function highRiskUnapproved(run: FactoryRunWaitInput): boolean {
  const risk = run.risk;
  if (risk?.level !== 'high') return false;
  const approval = run.mergeApproval;
  if (!approval) return true;
  if (approval.sha === risk.headSha) return false;
  return approvalGapFor(approval, risk.headSha) !== null;
}

/** The run a stacked run waits for once its checks passed, as a wait; null otherwise. */
function blockerWait(run: FactoryRunWaitInput): FactoryRunWait | null {
  if (run.state !== 'waiting_ci' || run.mergeWait?.kind !== 'blocker') return null;
  const on = run.stackedOn;
  return on && !on.retargeted ? { kind: 'blocker', issue: on.issueNumber } : null;
}

/** The merge lane's own record of a merging run, as a wait. */
function mergingWait(wait: Exclude<FactoryMergeWait, { kind: 'blocker' }>): FactoryRunWait {
  if (wait.kind === 'github') return wait;
  return wait.kind === 'ci'
    ? { kind: 'merging-ci', pendingChecks: wait.pendingChecks }
    : { kind: 'merge-queue', position: wait.position };
}

/**
 * What an admitted run waits for now, or null when nothing here applies (the
 * board then shows its state as before). Decided from the stored run and the
 * merge lane's state, in this order:
 * 1. held at the merge for a high-risk head (`isFactoryRunAwaitingApproval`) → needs approval;
 * 2. at `wait_ci` with GitHub refusing or failing the reads → waiting for GitHub;
 *    or at the end of `ci`, stacked on a run that has not merged → waiting for it;
 * 3. merging and not queued for the lane again, with what the merge step
 *    recorded → CI running, the merge queue, or waiting for GitHub;
 * 4. at `merge` with a passing review of its head: a high-risk head no
 *    approval covers, under a recorded `low_risk` policy → needs approval
 *    (it is held once it gets the lane);
 *    queued for the merge lane → waiting for the lane, behind its holder.
 */
export function factoryRunActiveWait(
  run: FactoryRunWaitInput,
  context: FactoryRunWaitContext,
): FactoryRunWait | null {
  if (isFactoryRunAwaitingApproval(run)) return { kind: 'needs-approval', lane: null };
  // By the state, not the step: a flow names its `wait_ci` step as it likes.
  if (run.state === 'waiting_ci' && run.mergeWait?.kind === 'github') return run.mergeWait;
  const blocker = blockerWait(run);
  if (blocker) return blocker;
  if (!isFactoryRunInFlight(run.state) || run.currentStep !== MERGE_STAGE) return null;
  const queued = context.mergeLane;
  // Queued for the lane again (a resumed run): what an earlier visit recorded is over.
  const recorded = run.mergeWait;
  if (run.state === 'merging' && recorded && recorded.kind !== 'blocker' && !queued) {
    return mergingWait(recorded);
  }
  if (!headReviewPassed(run)) return null;
  const lane = queued ? { behindIssue: queued.holderIssue } : null;
  // Only a run whose gate merges low-risk changes alone is held for its risk;
  // one whose policy is not recorded yet is not said to need an approval.
  if (run.autoMerge === 'low_risk' && highRiskUnapproved(run)) {
    return { kind: 'needs-approval', lane };
  }
  return lane ? { kind: 'merge-lane', ...lane } : null;
}
