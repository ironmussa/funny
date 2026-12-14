import { describe, expect, test } from 'bun:test';

import { HIGH_RISK_HOLD } from '../contracts/factory-run-vocabulary.js';
import {
  factoryMergeWaitSchema,
  factoryRunActiveWait,
  NO_FACTORY_RUN_WAIT_CONTEXT,
  type FactoryRunWaitContext,
  type FactoryRunWaitInput,
} from '../contracts/factory-run-waits.js';
import type { FactoryReviewVerdict } from '../contracts/factory.js';

const HEAD = 'ab341c9aa';

const passed = (sha: string): FactoryReviewVerdict => ({
  sha,
  verdict: 'pass',
  findings: [],
  reviewedAt: '2026-12-14T10:00:00Z',
});

const failed = (sha: string): FactoryReviewVerdict => ({
  sha,
  verdict: 'fail',
  findings: [{ severity: 'high', title: 'Breaks the build' }],
  reviewedAt: '2026-12-14T10:00:00Z',
});

/** A run at `merge`, its review of the head passed, low risk: the shape of #589 in the issue. */
const atMerge = (over: Partial<FactoryRunWaitInput> = {}): FactoryRunWaitInput => ({
  state: 'reviewing',
  currentStep: 'merge',
  failureReason: null,
  prUrl: 'https://github.com/o/r/pull/606',
  risk: { level: 'low', headSha: HEAD },
  reviews: [passed(HEAD)],
  mergeApproval: null,
  mergeWait: null,
  ...over,
});

const behind = (holderIssue: number | null): FactoryRunWaitContext => ({
  mergeLane: { holderIssue },
});

describe('what an admitted run waits for (factoryRunActiveWait)', () => {
  test('review passed at merge, queued for the merge lane: names the holder', () => {
    expect(factoryRunActiveWait(atMerge(), behind(591))).toEqual({
      kind: 'merge-lane',
      behindIssue: 591,
    });
    // A lane held by something that is not a run (a lane's sync): no number.
    expect(factoryRunActiveWait(atMerge(), behind(null))).toEqual({
      kind: 'merge-lane',
      behindIssue: null,
    });
    // Not queued for the lane: nothing to say beyond its state.
    expect(factoryRunActiveWait(atMerge(), NO_FACTORY_RUN_WAIT_CONTEXT)).toBeNull();
  });

  test('a head whose review did not pass, or another step, is not waiting for the lane', () => {
    expect(factoryRunActiveWait(atMerge({ reviews: [failed(HEAD)] }), behind(591))).toBeNull();
    expect(factoryRunActiveWait(atMerge({ reviews: [passed('older')] }), behind(591))).toBeNull();
    expect(factoryRunActiveWait(atMerge({ currentStep: 'review' }), behind(591))).toBeNull();
    // An ended or parked run waits for nothing the merge lane decides.
    expect(factoryRunActiveWait(atMerge({ state: 'failed' }), behind(591))).toBeNull();
  });

  test('review passed, high risk, no approval: needs approval (#593)', () => {
    const highRisk = atMerge({ risk: { level: 'high', headSha: HEAD } });
    expect(factoryRunActiveWait(highRisk, behind(591))).toEqual({ kind: 'needs-approval' });
    expect(factoryRunActiveWait(highRisk, NO_FACTORY_RUN_WAIT_CONTEXT)).toEqual({
      kind: 'needs-approval',
    });
    // Approved for this head: it only waits for the lane.
    const approved = { ...highRisk, mergeApproval: { sha: HEAD } };
    expect(factoryRunActiveWait(approved, behind(591))).toEqual({
      kind: 'merge-lane',
      behindIssue: 591,
    });
    // A factory that merges every change needs no approval.
    expect(factoryRunActiveWait(highRisk, { ...behind(591), mergesHighRisk: true })).toEqual({
      kind: 'merge-lane',
      behindIssue: 591,
    });
  });

  test('held at the merge for its risk: needs approval', () => {
    const held = atMerge({
      state: 'waiting_human',
      failureReason: HIGH_RISK_HOLD,
      risk: { level: 'high', headSha: HEAD },
    });
    expect(factoryRunActiveWait(held, NO_FACTORY_RUN_WAIT_CONTEXT)).toEqual({
      kind: 'needs-approval',
    });
  });

  test('merging, waiting on CI after the lane updated the branch: lists the pending checks (#591)', () => {
    const merging = atMerge({
      state: 'merging',
      mergeWait: { kind: 'ci', sha: HEAD, pendingChecks: ['security'] },
    });
    expect(factoryRunActiveWait(merging, NO_FACTORY_RUN_WAIT_CONTEXT)).toEqual({
      kind: 'merging-ci',
      pendingChecks: ['security'],
    });
    // Merging without a record of the lane: its state says it.
    expect(
      factoryRunActiveWait(atMerge({ state: 'merging' }), NO_FACTORY_RUN_WAIT_CONTEXT),
    ).toBeNull();
    // A record left on a run that is no longer merging is not read.
    expect(
      factoryRunActiveWait(
        atMerge({ state: 'waiting_ci', mergeWait: { kind: 'ci', sha: HEAD, pendingChecks: [] } }),
        NO_FACTORY_RUN_WAIT_CONTEXT,
      ),
    ).toBeNull();
  });

  test("in GitHub's merge queue: with its position, or without one", () => {
    const queued = (position: number | null) =>
      factoryRunActiveWait(
        atMerge({ state: 'merging', mergeWait: { kind: 'queue', position } }),
        NO_FACTORY_RUN_WAIT_CONTEXT,
      );
    expect(queued(2)).toEqual({ kind: 'merge-queue', position: 2 });
    expect(queued(null)).toEqual({ kind: 'merge-queue', position: null });
  });

  test('the stored merge wait parses both kinds', () => {
    expect(factoryMergeWaitSchema.parse({ kind: 'queue', position: null })).toEqual({
      kind: 'queue',
      position: null,
    });
    expect(
      factoryMergeWaitSchema.safeParse({ kind: 'ci', sha: HEAD, pendingChecks: 'x' }).success,
    ).toBe(false);
  });
});
