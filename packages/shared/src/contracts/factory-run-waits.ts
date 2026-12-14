/**
 * What an admitted factory run is waiting for, decided once on the server
 * from the stored run and sent with the run view as `activeWait` (openspec
 * factory-run-vocabulary). The board words it on the card's state chip; it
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
import { reviewAllowsMerge, type FactoryReviewVerdict } from './factory.js';

/** The flow step that merges (the merge lane's node). */
const MERGE_STEP = 'merge';

/**
 * Where the merge step's own wait stands, as the merge lane records it on the
 * run (`factory_runs.merge_wait`) while the run is `merging`:
 * - `ci`: it brought the branch up to date with its base, and waits for the
 *   checks of the new head `sha`; `pendingChecks` are the ones still running;
 * - `queue`: the pull request is in GitHub's merge queue, at `position` (1 is
 *   next), or null when GitHub gave none.
 */
export const factoryMergeWaitSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ci'), sha: z.string(), pendingChecks: z.array(z.string()) }),
  z.object({ kind: z.literal('queue'), position: z.number().int().nullable() }),
]);
export type FactoryMergeWait = z.infer<typeof factoryMergeWaitSchema>;

/** What an admitted run waits for, as the board's state chip says it. */
export type FactoryRunWait =
  /**
   * Its review passed and it is at `merge`, waiting for its repository's merge
   * lane (one merge at a time per repository and base). `behindIssue`: the
   * issue of the run that holds the lane, or null when it is not a run's (a
   * lane's sync) or not known.
   */
  | { kind: 'merge-lane'; behindIssue: number | null }
  /** Its head is high risk and no member approved merging it. */
  | { kind: 'needs-approval' }
  /** Merging: the lane updated the branch with its base, and its checks run again. */
  | { kind: 'merging-ci'; pendingChecks: string[] }
  /** Merging through GitHub's merge queue, at `position` (null: GitHub gave none). */
  | { kind: 'merge-queue'; position: number | null };

export type FactoryRunWaitKind = FactoryRunWait['kind'];

/** What `factoryRunActiveWait` reads of a run. */
export interface FactoryRunWaitInput extends FactoryRunOfferInput {
  currentStep: string | null;
  reviews: readonly FactoryReviewVerdict[];
  mergeApproval: { sha: string } | null;
  /** What the merge lane recorded; absent or null on rows from before it did. */
  mergeWait?: FactoryMergeWait | null;
}

/** What it needs besides the run, which the server reads elsewhere. */
export interface FactoryRunWaitContext {
  /**
   * The run is queued for its repository's merge lane (it waits for the
   * slot), held by the run of `holderIssue`; null when it is not waiting for it.
   */
  mergeLane: { holderIssue: number | null } | null;
  /** Its factory merges high-risk changes by itself (`autoMerge: all`): no approval is needed. */
  mergesHighRisk?: boolean;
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

/** The head is classified high risk, and no member approved merging that commit. */
function highRiskUnapproved(run: FactoryRunWaitInput): boolean {
  const risk = run.risk;
  return risk?.level === 'high' && run.mergeApproval?.sha !== risk.headSha;
}

/** The merge lane's own record of a merging run, as a wait. */
function mergingWait(wait: FactoryMergeWait): FactoryRunWait {
  return wait.kind === 'ci'
    ? { kind: 'merging-ci', pendingChecks: wait.pendingChecks }
    : { kind: 'merge-queue', position: wait.position };
}

/**
 * What an admitted run waits for now, or null when nothing here applies (the
 * board then shows its state as before). Decided from the stored run and the
 * merge lane's state, in this order:
 * 1. held at the merge for a high-risk head (`isFactoryRunAwaitingApproval`) → needs approval;
 * 2. merging, with what the merge lane recorded → CI on the updated branch, or the merge queue;
 * 3. at `merge` with a passing review of its head:
 *    a high-risk head no member approved → needs approval (it would be held once it gets the lane);
 *    queued for the merge lane → waiting for the lane, behind its holder.
 */
export function factoryRunActiveWait(
  run: FactoryRunWaitInput,
  context: FactoryRunWaitContext,
): FactoryRunWait | null {
  if (isFactoryRunAwaitingApproval(run)) return { kind: 'needs-approval' };
  if (!isFactoryRunInFlight(run.state) || run.currentStep !== MERGE_STEP) return null;
  if (run.state === 'merging' && run.mergeWait) return mergingWait(run.mergeWait);
  if (!headReviewPassed(run)) return null;
  if (highRiskUnapproved(run) && !context.mergesHighRisk) return { kind: 'needs-approval' };
  if (context.mergeLane) return { kind: 'merge-lane', behindIssue: context.mergeLane.holderIssue };
  return null;
}
