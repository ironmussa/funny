/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * The review decision on a pull request, as the factory reads it (openspec
 * factory-delivery, D4): from the reviews GitHub lists, not GitHub's
 * `reviewDecision`, which is null on a branch without a review requirement
 * (the usual case for a lane's target). Pure.
 */

import type { FactoryPrReviewState } from '@funny/shared/contracts/factory';

/** What `reviewStateOf` reads of one review. */
export interface ReviewOfState {
  author: string;
  /** `APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`, `DISMISSED`, … */
  reviewState: string | null;
  createdAt: string;
}

/**
 * The decision of the reviews that count: each reviewer's latest approval or
 * request for changes (a later comment review keeps it, a dismissal drops
 * it), from reviewers `counts` accepts (writers, never the factory itself).
 * `changes_requested` when any asks for changes, `approved` when any
 * approved, else `none`.
 */
export function reviewStateOf(
  reviews: readonly ReviewOfState[],
  counts: (author: string) => boolean,
): FactoryPrReviewState {
  const latest = new Map<string, 'APPROVED' | 'CHANGES_REQUESTED'>();
  const ordered = [...reviews].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const review of ordered) {
    if (!review.author || !counts(review.author)) continue;
    if (review.reviewState === 'APPROVED' || review.reviewState === 'CHANGES_REQUESTED') {
      latest.set(review.author, review.reviewState);
    } else if (review.reviewState === 'DISMISSED') {
      latest.delete(review.author);
    }
  }
  const decisions = [...latest.values()];
  if (decisions.includes('CHANGES_REQUESTED')) return 'changes_requested';
  return decisions.includes('APPROVED') ? 'approved' : 'none';
}
