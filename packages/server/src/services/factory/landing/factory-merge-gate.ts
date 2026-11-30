/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * The merge gate (openspec factory-merge-gate): whether the factory may merge
 * one commit of a pull request, decided from the records its run stored for
 * that commit. Merging alone and merging in a batch both ask it; bringing the
 * records up to the commit (carrying them across a base merge, moving an
 * approval, classifying, proving) is the caller's.
 */

import {
  HIGH_RISK_HOLD,
  proofLetsMerge,
  reviewAllowsMerge,
  type FactoryAutoMerge,
  type FactoryRegressionProof,
  type FactoryReviewVerdict,
  type FactoryRisk,
} from '@funny/shared/contracts/factory';

/** The reason the review hold stores on its run. */
export const REVIEW_FAILED_HOLD = 'review failed';

/** One commit's records, as its run stored them, and what the flow asks of them. */
export interface MergeGateInput {
  /** The commit to merge. */
  sha: string;
  reviews: readonly FactoryReviewVerdict[];
  risk: FactoryRisk | null | undefined;
  /** The commit a member's merge approval covers now, or null. */
  approvedSha: string | null | undefined;
  regressionProof: FactoryRegressionProof | null | undefined;
  autoMerge: FactoryAutoMerge | undefined;
  requireReview: boolean;
  requireRegressionProof: boolean;
}

/**
 * The gate's answer: merge; hold for a person, with the reason the run stores;
 * or not ready, naming the record that does not cover the commit yet.
 */
export type MergeGateAnswer =
  | { kind: 'merge' }
  | { kind: 'hold'; reason: typeof REVIEW_FAILED_HOLD }
  | { kind: 'hold'; reason: typeof HIGH_RISK_HOLD; riskReasons: string[] }
  | { kind: 'not-ready'; missing: 'review' | 'risk' | 'proof' };

/** An answer of one of the gate's checks: null when that record lets the commit through. */
type CheckAnswer = Exclude<MergeGateAnswer, { kind: 'merge' }> | null;

/** The review check: the commit has a verdict of the flow's own review, and it allows a merge. */
export function reviewCheck(sha: string, reviews: MergeGateInput['reviews']): CheckAnswer {
  const verdict = reviews.find((review) => review.sha === sha);
  if (!verdict) return { kind: 'not-ready', missing: 'review' };
  return reviewAllowsMerge(verdict) ? null : { kind: 'hold', reason: REVIEW_FAILED_HOLD };
}

/**
 * The risk check: the commit is classified, and low risk or approved by a
 * member. A factory that merges every change skips it.
 */
export function riskCheck(
  input: Pick<MergeGateInput, 'sha' | 'risk' | 'approvedSha' | 'autoMerge'>,
): CheckAnswer {
  if (input.autoMerge === 'all') return null;
  const { sha, risk } = input;
  // What was not classified was not checked.
  if (risk?.headSha !== sha) return { kind: 'not-ready', missing: 'risk' };
  if (risk.level !== 'high' || input.approvedSha === sha) return null;
  return { kind: 'hold', reason: HIGH_RISK_HOLD, riskReasons: risk.reasons };
}

/** The proof check: a regression proof of the commit that lets it merge. */
export function proofCheck(sha: string, proof: MergeGateInput['regressionProof']): CheckAnswer {
  return proof?.headSha === sha && proofLetsMerge(proof)
    ? null
    : { kind: 'not-ready', missing: 'proof' };
}

/**
 * Whether the factory may merge `input.sha`, checked in order: review, risk,
 * regression proof. A path that brings records up between the checks (the
 * run merging alone) asks each check in turn; the answers are the same.
 */
export function mergeGate(input: MergeGateInput): MergeGateAnswer {
  return (
    (input.requireReview ? reviewCheck(input.sha, input.reviews) : null) ??
    riskCheck(input) ??
    (input.requireRegressionProof ? proofCheck(input.sha, input.regressionProof) : null) ?? {
      kind: 'merge',
    }
  );
}
