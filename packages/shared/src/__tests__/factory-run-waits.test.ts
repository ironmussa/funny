import { describe, expect, test } from 'bun:test';

import { HIGH_RISK_HOLD } from '../contracts/factory-run-vocabulary.js';
import {
  factoryMergeWaitSchema,
  factoryRunActiveWait,
  NO_FACTORY_RUN_WAIT_CONTEXT,
  type FactoryRunWaitContext,
  type FactoryRunWaitInput,
} from '../contracts/factory-run-waits.js';
import type { FactoryMergeApproval, FactoryReviewVerdict } from '../contracts/factory.js';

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
  autoMerge: 'low_risk',
  ...over,
});

const approval = (sha: string): FactoryMergeApproval => ({
  sha,
  userId: 'alice',
  at: '2026-12-14T11:00:00Z',
});

const gapTo = (to: string): NonNullable<FactoryMergeApproval['gap']> => ({
  to,
  at: '2026-12-14T11:30:00Z',
  lines: 120,
  files: ['src/a.ts'],
  moreFiles: 0,
  newFiles: [],
  newRiskKeys: [],
  reason: 'the change grew',
});

const behind = (holderIssue: number | null): FactoryRunWaitContext => ({
  mergeLane: { holderIssue },
});

describe('a stacked run at the end of its CI', () => {
  const stacked = (over: Partial<FactoryRunWaitInput> = {}) =>
    factoryRunActiveWait(
      atMerge({
        state: 'waiting_ci',
        currentStep: 'ci',
        mergeWait: { kind: 'blocker' },
        stackedOn: { issueNumber: 772, retargeted: false },
        ...over,
      }),
      NO_FACTORY_RUN_WAIT_CONTEXT,
    );

  test('waits for the run it is stacked on, by its issue', () => {
    expect(stacked()).toEqual({ kind: 'blocker', issue: 772 });
  });

  test('waits for nothing here while its checks run, once retargeted, or in another state', () => {
    expect(stacked({ mergeWait: null })).toBeNull();
    expect(stacked({ stackedOn: { issueNumber: 772, retargeted: true } })).toBeNull();
    expect(stacked({ state: 'failed' })).toBeNull();
    expect(stacked({ state: 'merging', currentStep: 'merge' })).toBeNull();
  });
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

  test('review passed, high risk, no approval: needs approval, still behind the lane (#593)', () => {
    const highRisk = atMerge({ risk: { level: 'high', headSha: HEAD } });
    // Not held yet: the approval is not offered, and the lane wait is kept.
    expect(factoryRunActiveWait(highRisk, behind(591))).toEqual({
      kind: 'needs-approval',
      lane: { behindIssue: 591 },
    });
    expect(factoryRunActiveWait(highRisk, NO_FACTORY_RUN_WAIT_CONTEXT)).toEqual({
      kind: 'needs-approval',
      lane: null,
    });
    // Approved for this head: it only waits for the lane.
    const approved = { ...highRisk, mergeApproval: approval(HEAD) };
    expect(factoryRunActiveWait(approved, behind(591))).toEqual({
      kind: 'merge-lane',
      behindIssue: 591,
    });
    // A flow that merges every change (`auto_merge: all`, from the factory or
    // its .funny/factory.yaml) needs no approval.
    expect(factoryRunActiveWait({ ...highRisk, autoMerge: 'all' }, behind(591))).toEqual({
      kind: 'merge-lane',
      behindIssue: 591,
    });
    // A policy not recorded yet (an older run) claims no approval.
    expect(factoryRunActiveWait({ ...highRisk, autoMerge: null }, behind(591))).toEqual({
      kind: 'merge-lane',
      behindIssue: 591,
    });
  });

  test('an approval of another commit is not counted missing until the gate found it does not cover the head', () => {
    const older = {
      ...atMerge({ risk: { level: 'high', headSha: HEAD } }),
      mergeApproval: approval('0ld0ld0'),
    };
    // The merge gate may move it to the head (a base merge, a small adjustment).
    expect(factoryRunActiveWait(older, behind(591))).toEqual({
      kind: 'merge-lane',
      behindIssue: 591,
    });
    // It found the head differs too much: the member is asked again.
    const gapped = {
      ...older,
      mergeApproval: { ...approval('0ld0ld0'), gap: gapTo(HEAD) },
    };
    expect(factoryRunActiveWait(gapped, behind(591))).toEqual({
      kind: 'needs-approval',
      lane: { behindIssue: 591 },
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
      lane: null,
    });
  });

  test('a merging run queued for the lane again shows the lane, not what an earlier visit recorded', () => {
    const resumed = atMerge({
      state: 'merging',
      mergeWait: { kind: 'ci', pendingChecks: ['security'] },
    });
    expect(factoryRunActiveWait(resumed, behind(591))).toEqual({
      kind: 'merge-lane',
      behindIssue: 591,
    });
  });

  test('merging, waiting on CI: lists the pending checks (#591)', () => {
    const merging = atMerge({
      state: 'merging',
      mergeWait: { kind: 'ci', pendingChecks: ['security'] },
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
        atMerge({ state: 'waiting_ci', mergeWait: { kind: 'ci', pendingChecks: [] } }),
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

  test('GitHub refused or failed the CI read: waits for GitHub, at wait_ci or merging (#771)', () => {
    const mergeWait = {
      kind: 'github' as const,
      cause: 'rate-limited' as const,
      resetAt: '2026-12-16T04:00:00.000Z',
    };
    const waitOf = (over: Partial<FactoryRunWaitInput>, context = NO_FACTORY_RUN_WAIT_CONTEXT) =>
      factoryRunActiveWait(atMerge({ mergeWait, ...over }), context);
    // A flow names its `wait_ci` step as it likes: the state says the run is there.
    expect(waitOf({ state: 'waiting_ci', currentStep: 'ci', reviews: [] })).toEqual(mergeWait);
    expect(waitOf({ state: 'merging' })).toEqual(mergeWait);
    // Queued for the lane again, on another step, or ended: the record is over.
    expect(waitOf({ state: 'merging' }, behind(591))?.kind).toBe('merge-lane');
    expect(waitOf({ state: 'reviewing', currentStep: 'review' })).toBeNull();
    expect(waitOf({ state: 'failed', currentStep: 'ci' })).toBeNull();
  });

  test('the stored merge wait parses a wait for GitHub, with or without a reset time', () => {
    for (const resetAt of ['2026-12-16T04:00:00.000Z', null]) {
      const stored = { kind: 'github', cause: 'transient', resetAt };
      expect(factoryMergeWaitSchema.safeParse(stored).data).toEqual(stored as never);
    }
    expect(factoryMergeWaitSchema.safeParse({ kind: 'ci', pendingChecks: ['a'] }).success).toBe(
      true,
    );
  });

  test('the stored merge wait parses both kinds', () => {
    expect(factoryMergeWaitSchema.parse({ kind: 'queue', position: null })).toEqual({
      kind: 'queue',
      position: null,
    });
    expect(factoryMergeWaitSchema.safeParse({ kind: 'ci', pendingChecks: 'x' }).success).toBe(
      false,
    );
  });
});
