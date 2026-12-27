/**
 * Stacked pull requests (openspec factory-integration 5.2, D10): an issue
 * whose one blocker is in flight with a pull request starts on its branch;
 * the run waits for the blocker at the end of `ci`, parks if it ends without
 * merging, and is retargeted to the default branch before it merges.
 */
import { describe, expect, test } from 'bun:test';

import type { FactoryStackedOn, FactoryWaitReason } from '@funny/shared/contracts/factory';
import { ok, okAsync } from 'neverthrow';

import {
  dependenciesOf,
  pathsHeld,
  stackTarget,
} from '../../../services/factory/admission/index.js';
import { integrateStacked } from '../../../services/factory/engine/factory-early-watch.js';
import {
  createStacking,
  type BlockerState,
} from '../../../services/factory/engine/factory-stacking.js';
import { busyPathsOf } from '../../../services/factory/roles/factory-triage.js';
import type { FactoryRunView } from '../../../services/factory/runs/factory-runs.js';

const on: FactoryStackedOn = {
  runId: 'blocker-run',
  issueNumber: 7,
  branch: 'factory/issue-7-abcdef12',
  retargeted: false,
};

function stacking(states: BlockerState[], over: { retarget?: () => Promise<unknown> } = {}) {
  const recorded: unknown[] = [];
  const retargets: string[] = [];
  const queue = [...states];
  const stack = createStacking({
    stackedOn: on,
    defaultBranch: () => okAsync('main'),
    blockerState: async () => queue.shift() ?? 'merged',
    retarget: async (base) => {
      retargets.push(base);
      await over.retarget?.();
      return ok(undefined);
    },
    record: async (input) => {
      recorded.push(input);
    },
    signal: new AbortController().signal,
    pollMs: 1,
  });
  return { stack, recorded, retargets };
}

describe('a stacked run', () => {
  test("builds on its blocker's branch until the blocker lands, then on the default branch", async () => {
    const { stack } = stacking(['in-flight']);
    expect((await stack.base())?._unsafeUnwrap()).toBe('factory/issue-7-abcdef12');
    expect(stack.diffBase()).toBe('factory/issue-7-abcdef12');
    expect(await stack.retargetIfLanded()).toBe('retargeted');
    expect((await stack.base())?._unsafeUnwrap()).toBe('main');
    expect(stack.diffBase()).toBeNull();
  });

  test('starts from the default branch once the blocker merged, before it is retargeted', async () => {
    const { stack, retargets } = stacking(['merged']);
    expect((await stack.base())?._unsafeUnwrap()).toBe('main');
    expect(retargets).toEqual([]);
  });

  test('integrates the default branch, retargeted first, once its blocker merged', async () => {
    const { stack, retargets } = stacking(['merged']);
    expect((await stack.integrationBase())._unsafeUnwrap()).toBe('main');
    expect(retargets).toEqual(['main']);
    expect(stack.onBlocker()).toBe(false);
  });

  // The blocker's run learns of its merge up to half a minute after GitHub deleted its branch.
  test('a failed integration waits for the blocker to be recorded as merged, not for long', async () => {
    const late = stacking(['in-flight', 'in-flight', 'merged']);
    expect(await late.stack.landedDuring(on.branch)).toBe(true);
    expect(await late.stack.landedDuring('main')).toBe(false);
    const working = stacking(Array.from({ length: 20 }, () => 'in-flight' as const));
    expect(await working.stack.landedDuring(on.branch)).toBe(false);
    expect(await stacking(['gone']).stack.landedDuring(on.branch)).toBe(false);
  });

  test('waits at the end of ci while the blocker is in flight, and goes on once it merged', async () => {
    const { stack, recorded } = stacking(['in-flight', 'in-flight', 'merged']);
    expect(await stack.waitForBlocker()).toBeNull();
    // The board is told once that it waits for the blocker, not for CI, and once that it no longer does.
    expect(recorded).toEqual([{ mergeWait: { kind: 'blocker' } }, { mergeWait: null }]);
  });

  test('parks when the blocker ends without merging', async () => {
    const { stack } = stacking(['in-flight', 'gone']);
    expect(await stack.waitForBlocker()).toContain('(#7) ended without merging');
  });

  test('is retargeted to the default branch only once its blocker landed', async () => {
    const early = stacking(['in-flight']);
    expect(await early.stack.retargetIfLanded()).toEqual({
      error: expect.stringContaining('has not merged yet'),
    });
    expect(early.retargets).toEqual([]);
    const landed = stacking(['merged']);
    expect(await landed.stack.retargetIfLanded()).toBe('retargeted');
    expect(landed.retargets).toEqual(['main']);
    // The run keeps the base its pull request merges into now (issue #618).
    expect(landed.recorded).toEqual([{ stackedOn: { ...on, retargeted: true }, prBase: 'main' }]);
    // Retargeted once: a later merge goes on as any run.
    expect(await landed.stack.retargetIfLanded()).toBe('not-stacked');
  });

  test('a pull request already on the default branch is not retargeted, only recorded', async () => {
    const { stack, recorded, retargets } = stacking(['merged', 'merged']);
    expect(await stack.landed()).toBe(true);
    expect(await stack.retargetIfLanded('main')).toBe('retargeted');
    expect(retargets).toEqual([]);
    expect(recorded).toEqual([{ stackedOn: { ...on, retargeted: true }, prBase: 'main' }]);
    expect(await stack.landed()).toBe(false);
  });

  test('a run that is not stacked waits for nothing', async () => {
    const stack = createStacking({
      stackedOn: null,
      defaultBranch: () => okAsync('main'),
      record: async () => undefined,
      signal: new AbortController().signal,
    });
    expect(await stack.waitForBlocker()).toBeNull();
    expect(await stack.retargetIfLanded()).toBe('not-stacked');
    expect((await stack.base())?._unsafeUnwrap()).toBe('main');
  });
});

describe('admission with dependencies: stack', () => {
  const factory = (dependencies: 'wait' | 'stack') => ({ dependencies });
  type BlockerRun = Pick<FactoryRunView, 'id' | 'issueNumber' | 'state' | 'prUrl'>;
  const blockerRun = (over: Partial<BlockerRun> = {}): BlockerRun => ({
    id: 'blocker-run-id',
    issueNumber: 7,
    state: 'waiting_ci',
    prUrl: 'https://github.com/o/r/pull/70',
    ...over,
  });
  const ctx = (runs: BlockerRun[]) => ({ runs });
  const inProgress: FactoryWaitReason = { kind: 'blocker-in-progress', blockers: [7] };

  test('one blocker in flight with a pull request: stack on its branch', () => {
    expect(stackTarget(factory('stack'), ctx([blockerRun()]), inProgress)).toEqual({
      runId: 'blocker-run-id',
      issueNumber: 7,
      branch: 'factory/issue-7-blocker-',
      retargeted: false,
    });
  });

  test('wait mode, two blockers, a blocker with no pull request yet, or one that failed: wait', () => {
    expect(stackTarget(factory('wait'), ctx([blockerRun()]), inProgress)).toBeNull();
    expect(
      stackTarget(factory('stack'), ctx([blockerRun()]), {
        kind: 'blocker-in-progress',
        blockers: [7, 8],
      }),
    ).toBeNull();
    expect(
      stackTarget(factory('stack'), ctx([blockerRun({ prUrl: null })]), inProgress),
    ).toBeNull();
    expect(
      stackTarget(factory('stack'), ctx([blockerRun()]), {
        kind: 'blocker-failed',
        blockers: [7],
      }),
    ).toBeNull();
  });
});

describe('the send chooses wait or stack', () => {
  const factory = (dependencies: 'wait' | 'stack') => ({ dependencies });
  test("a send's choice wins over the factory's setting", () => {
    expect(dependenciesOf(factory('wait'), { requestedRoute: { dependencies: 'stack' } })).toEqual({
      dependencies: 'stack',
    });
    expect(dependenciesOf(factory('stack'), { requestedRoute: { dependencies: 'wait' } })).toEqual({
      dependencies: 'wait',
    });
  });

  test("a send that chose nothing follows the factory's setting", () => {
    expect(dependenciesOf(factory('stack'), { requestedRoute: null })).toEqual({
      dependencies: 'stack',
    });
    expect(dependenciesOf(factory('wait'), { requestedRoute: { baseBranch: 'qa' } })).toEqual({
      dependencies: 'wait',
    });
  });
});

describe('path reservation of a stacked run', () => {
  const triaged = (likelyPaths: string[]) => ({
    decision: 'ready' as const,
    at: '2026-11-23T00:00:00Z',
    contract: { acceptanceCriteria: ['done'], likelyPaths, riskHints: [] },
  });
  const blocker = {
    id: 'blocker-run-id',
    issueNumber: 80,
    state: 'waiting_ci' as const,
    triage: triaged(['src/pad.js', 'src/index.json']),
  };
  const other = { ...blocker, id: 'other-run-id', issueNumber: 90 };
  const stacked = { id: 'stacked-run-id', triage: triaged(['src/table.js', 'src/index.json']) };
  const runsOf = (runs: Array<typeof blocker>) => ({ runs });

  // Found in the E2E: #81, stacked on #80, waited for #80 because both add a module to src/index.json.
  test("is not held by the paths of the run it stacks on, only by another run's", () => {
    expect(pathsHeld(runsOf([blocker]), stacked, { runId: 'blocker-run-id' })).toBeNull();
    expect(pathsHeld(runsOf([blocker]), stacked, null)).toEqual({
      kind: 'paths-overlap',
      blockers: [80],
    });
    expect(pathsHeld(runsOf([blocker, other]), stacked, { runId: 'blocker-run-id' })).toEqual({
      kind: 'paths-overlap',
      blockers: [90],
    });
  });

  // #450 (2026-11-25): approved, retried, and queued 50 minutes behind #480 with its pull request open.
  test('a run that already has a pull request waits for no paths', () => {
    const retried = { ...stacked, prUrl: 'https://github.com/o/r/pull/466' };
    expect(pathsHeld(runsOf([blocker]), retried, null)).toBeNull();
    expect(pathsHeld(runsOf([blocker]), { ...stacked, prUrl: null }, null)).toEqual({
      kind: 'paths-overlap',
      blockers: [80],
    });
  });

  // openspec factory-merge-fewer-bounces, D6: with the factory's setting on, a
  // run parked for a member's approval keeps its paths for 12 hours.
  describe('a run parked for an approval', () => {
    const now = Date.parse('2026-11-25T12:00:00Z');
    const parked = (hoursAgo: number, failureReason = 'high risk') => ({
      ...blocker,
      state: 'waiting_human' as const,
      failureReason,
      prUrl: 'https://github.com/o/r/pull/80',
      completedAt: new Date(now - hoursAgo * 60 * 60 * 1000).toISOString(),
    });
    const held = (runs: Array<ReturnType<typeof parked>>, setting: boolean) =>
      pathsHeld({ runs, approvalHold: setting ? { now } : null }, stacked, null);

    test('keeps its paths, and the run waiting for it is told it waits for an approval', () => {
      expect(held([parked(1)], true)).toEqual({ kind: 'paths-awaiting-approval', blockers: [80] });
    });

    test('holds none once 12 hours passed', () => {
      expect(held([parked(13)], true)).toBeNull();
    });

    test('holds none when it parked for another reason', () => {
      expect(held([parked(1, 'review failed')], true)).toBeNull();
    });

    test('holds none with the setting off', () => {
      expect(held([parked(1)], false)).toBeNull();
    });

    test('a run that is working on the same files still names the plain overlap', () => {
      const working = { ...parked(1), id: 'other-run-id', issueNumber: 90, state: 'working' };
      expect(
        pathsHeld({ runs: [parked(1), working], approvalHold: { now } }, stacked, null),
      ).toEqual({ kind: 'paths-overlap', blockers: [80, 90] });
    });
  });

  // openspec factory-stack-on-path-overlap D2 (#661): a run that stacks sees a run
  // parked with its pull request open as holding its paths; one that waits does not.
  test('a parked run with an open pull request holds its paths only for a run that stacks', () => {
    const parked = {
      ...blocker,
      state: 'waiting_human' as const,
      failureReason: 'CI blocked',
      prUrl: 'https://github.com/o/r/pull/80',
    };
    expect(busyPathsOf([parked], stacked.id)).toEqual([]);
    expect(busyPathsOf([parked], stacked.id, null, null, true)).toEqual([
      { issue: 80, paths: ['src/pad.js', 'src/index.json'] },
    ]);
    // Parked without a pull request: nothing to build on, nothing held.
    expect(busyPathsOf([{ ...parked, prUrl: null }], stacked.id, null, null, true)).toEqual([]);
  });

  // Found in the E2E: triage itself held #87, stacked on #86, for #86's paths.
  test('the paths triage holds a stacked run for leave out the run it stacks on', () => {
    expect(busyPathsOf([blocker, other], stacked.id, 'blocker-run-id')).toEqual([
      { issue: 90, paths: ['src/pad.js', 'src/index.json'] },
    ]);
    expect(busyPathsOf([blocker], stacked.id)).toEqual([
      { issue: 80, paths: ['src/pad.js', 'src/index.json'] },
    ]);
  });

  // Found in the E2E: #86, retried while #87 waited on it at the end of ci, was held for #87's paths.
  test('a blocker is not held by the paths of a run stacked on it (they would wait for each other)', () => {
    const stackedRun = {
      ...blocker,
      id: 'stacked-run-id',
      issueNumber: 81,
      triage: stacked.triage,
      stackedOn: { runId: 'blocker-run-id' },
    };
    expect(busyPathsOf([stackedRun, other], 'blocker-run-id')).toEqual([
      { issue: 90, paths: ['src/pad.js', 'src/index.json'] },
    ]);
  });
});

describe("a push to the blocker's branch", () => {
  test('integrates the runs stacked on it; the first look only learns the head', async () => {
    const heads = ['a1', 'a1', 'a2'];
    const asked: string[] = [];
    const deps = {
      lastBlockerHead: new Map<string, string>(),
      candidates: async () => [{ runId: 'stacked', blockerPr: 70 }],
      blockerHead: async () => heads.shift() ?? null,
      integrate: async (runId: string) => {
        asked.push(runId);
        return 'integrated' as const;
      },
    };
    await integrateStacked(deps);
    await integrateStacked(deps);
    expect(asked).toEqual([]);
    await integrateStacked(deps);
    expect(asked).toEqual(['stacked']);
  });

  test('forgets a run that is no longer stacked', async () => {
    let candidates = [
      { runId: 'stacked', blockerPr: 70 },
      { runId: 'ended', blockerPr: 71 },
    ];
    const deps = {
      lastBlockerHead: new Map<string, string>(),
      candidates: async () => candidates,
      blockerHead: async () => 'a1',
      integrate: async () => 'integrated' as const,
    };
    await integrateStacked(deps);
    expect([...deps.lastBlockerHead.keys()].sort()).toEqual(['ended', 'stacked']);

    candidates = [{ runId: 'stacked', blockerPr: 70 }];
    await integrateStacked(deps);

    expect([...deps.lastBlockerHead.keys()]).toEqual(['stacked']);
  });
});
