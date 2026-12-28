/**
 * The admission decision (openspec factory-admission-decision): which queued
 * run starts and why each other one waits, decided from plain values. No
 * watcher, no database, no GitHub: a test states what GitHub would answer and
 * reads the verdict, and the order in which the decision asked for each fact.
 */
import { describe, expect, test } from 'bun:test';

import type { IssueBlocker } from '@funny/core/github-app';
import type { FactoryWaitReason } from '@funny/shared/contracts/factory';
import { FACTORY_ON_HOLD_LABEL } from '@funny/shared/contracts/factory';

import {
  admissionPass,
  decideQueuedRun,
  labelledQueueChanges,
  labelledRunsOutOfAutomaticMode,
  MAX_ATTEMPTS,
  mayQueueAgain,
  mergeInKey,
  planAdmissionRound,
  proofNotConfigured,
  type AdmissionBase,
  type AdmissionFacts,
  type AdmissionNeed,
  type AdmissionPass,
  type QueuedRunVerdict,
} from '../../../services/factory/admission/index.js';
import type { FactoryIssueDetail } from '../../../services/factory/host/index.js';
import type { FactoryRunView } from '../../../services/factory/runs/index.js';

const REPO = 'o/r';
const NOW = Date.parse('2026-11-30T12:00:00Z');

let ids = 0;
const run = (over: Partial<FactoryRunView> = {}): FactoryRunView =>
  ({
    id: `run-${++ids}`,
    factoryId: 'f1',
    issueNumber: 10,
    state: 'requested',
    source: 'manual',
    flowName: null,
    baseBranch: null,
    lane: null,
    prUrl: null,
    triage: null,
    waitReason: null,
    stackedOn: null,
    mergeSha: null,
    threadIds: [],
    reviews: [],
    requestedRoute: null,
    failureReason: null,
    completedAt: null,
    ...over,
  }) as FactoryRunView;

const issue = (number: number, over: Partial<FactoryIssueDetail> = {}): FactoryIssueDetail => ({
  number,
  title: `#${number}`,
  url: `https://github.com/${REPO}/issues/${number}`,
  state: 'open',
  labels: [],
  ...over,
});

const blocker = (number: number, over: Partial<IssueBlocker> = {}): IssueBlocker => ({
  number,
  repo: REPO,
  open: true,
  ...over,
});

const triaged = (likelyPaths: string[]) =>
  ({
    decision: 'ready',
    at: '2026-11-23T00:00:00Z',
    contract: { acceptanceCriteria: ['done'], likelyPaths, riskHints: [] },
  }) as FactoryRunView['triage'];

function pass(
  runs: FactoryRunView[],
  over: {
    dependencies?: 'wait' | 'stack';
    holdPathsAwaitingApproval?: boolean;
    incidents?: Record<string, string>;
    accountLimit?: { resetsAt: string | null };
    ciLimit?: AdmissionPass['ciLimit'];
    usageHold?: AdmissionPass['usageHold'];
  } = {},
): AdmissionPass {
  return admissionPass({
    factory: {
      flowName: 'issue-to-merge',
      dependencies: over.dependencies ?? 'wait',
      holdPathsAwaitingApproval: over.holdPathsAwaitingApproval ?? false,
    },
    repo: REPO,
    runs,
    incidents: new Map(Object.entries(over.incidents ?? {})),
    accountLimit: over.accountLimit ?? null,
    ciLimit: over.ciLimit ?? null,
    usageHold: over.usageHold ?? null,
    now: NOW,
  });
}

/** What GitHub (and the lane reads) would answer; anything absent is a default. */
interface World {
  proofReady?: Record<string, boolean>;
  issues?: Record<number, FactoryIssueDetail | 'unreadable'>;
  bases?: Record<string, AdmissionBase | { wait: FactoryWaitReason }>;
  ownBranch?: string | null;
  blockers?: Record<number, IssueBlocker[] | null>;
  mergeIn?: Record<string, boolean>;
}

/** Answer the decision's needs from `world`, as the watcher reads them; the needs in order. */
function answer(world: World) {
  const facts = {
    proofReady: new Map<string, boolean>(),
    issues: new Map<number, FactoryIssueDetail | 'unreadable'>(),
    bases: new Map<string, AdmissionBase | { wait: FactoryWaitReason }>(),
    ownBranch: undefined as string | null | undefined,
    blockers: new Map<number, IssueBlocker[] | null>(),
    mergeIn: new Map<string, boolean>(),
  };
  const asked: AdmissionNeed[] = [];
  const read = (need: AdmissionNeed) => {
    asked.push(need);
    switch (need.fact) {
      case 'proof-ready':
        facts.proofReady.set(need.flowName, world.proofReady?.[need.flowName] ?? true);
        return;
      case 'issue':
        facts.issues.set(need.issue, world.issues?.[need.issue] ?? issue(need.issue));
        return;
      case 'base':
        facts.bases.set(need.run.id, world.bases?.[need.run.id] ?? { branch: 'main', lane: null });
        return;
      case 'own-branch':
        facts.ownBranch = world.ownBranch === undefined ? 'main' : world.ownBranch;
        return;
      case 'blockers':
        facts.blockers.set(
          need.issue,
          world.blockers && need.issue in world.blockers ? world.blockers[need.issue]! : [],
        );
        return;
      case 'merge-in': {
        const key = mergeInKey(need.run.id, need.branch);
        facts.mergeIn.set(key, world.mergeIn?.[key] ?? false);
        return;
      }
    }
  };
  return { facts: facts as AdmissionFacts, asked, read };
}

function decide(p: AdmissionPass, queued: FactoryRunView, world: World = {}) {
  const { facts, asked, read } = answer(world);
  for (let i = 0; i < 100; i++) {
    const verdict = decideQueuedRun(p, queued, facts);
    if (!('need' in verdict)) return { verdict, asked };
    read(verdict.need);
  }
  throw new Error('the decision kept asking');
}

function plan(p: AdmissionPass, queue: FactoryRunView[], slots: number, world: World = {}) {
  const { facts, read } = answer(world);
  for (let i = 0; i < 500; i++) {
    const round = planAdmissionRound(p, queue, slots, facts);
    if (!round.need) return round;
    read(round.need);
  }
  throw new Error('the plan kept asking');
}

const waits = (reason: FactoryWaitReason): QueuedRunVerdict => ({
  kind: 'wait',
  waitReason: reason,
});

describe('the pass', () => {
  test("keeps each issue's latest run, the delegated issues and the queued ones", () => {
    const p = pass([
      run({ issueNumber: 1, state: 'failed' }),
      run({ issueNumber: 1, state: 'merged' }),
      run({
        issueNumber: 2,
        state: 'done',
        triage: { decision: 'too_big', at: 'x', items: [], splitInto: [5] } as never,
      }),
      run({ issueNumber: 3, state: 'requested' }),
      run({ issueNumber: null, state: 'requested' }),
    ]);
    expect([...p.latestRuns]).toEqual([
      [1, 'failed'],
      [2, 'done'],
      [3, 'requested'],
    ]);
    expect([...p.delegated]).toEqual([2]);
    expect([...p.queued]).toEqual([3]);
  });

  test('holds paths awaiting an approval only with the setting on, at the given time', () => {
    expect(pass([]).approvalHold).toBeNull();
    expect(pass([], { holdPathsAwaitingApproval: true }).approvalHold).toEqual({ now: NOW });
  });
});

describe('one queued run', () => {
  test('an issue with nothing holding it starts on its base, clearing its wait reason', () => {
    const queued = run();
    const { verdict, asked } = decide(pass([queued]), queued);
    expect(verdict).toEqual({
      kind: 'start',
      base: { branch: 'main', lane: null },
      stackedOn: null,
      waitReason: null,
    });
    expect(asked.map((need) => need.fact)).toEqual(['proof-ready', 'issue', 'base', 'blockers']);
  });

  test('a flow with no proof rules waits and blocks the factory, before the issue is read', () => {
    const queued = run({ flowName: 'custom' });
    const { verdict, asked } = decide(pass([queued]), queued, { proofReady: { custom: false } });
    expect(verdict).toEqual({
      kind: 'wait',
      waitReason: { kind: 'proof-not-configured', blockers: [] },
      factoryBlocked: proofNotConfigured('custom'),
    });
    expect(asked).toEqual([{ fact: 'proof-ready', flowName: 'custom' }]);
  });

  test("a run with no flow of its own uses the factory's", () => {
    const queued = run();
    const { asked } = decide(pass([queued]), queued);
    expect(asked[0]).toEqual({ fact: 'proof-ready', flowName: 'issue-to-merge' });
  });

  test('an unreadable issue is skipped, a closed one dropped', () => {
    const queued = run({ issueNumber: 4 });
    expect(decide(pass([queued]), queued, { issues: { 4: 'unreadable' } }).verdict).toEqual({
      kind: 'skip',
    });
    expect(
      decide(pass([queued]), queued, { issues: { 4: issue(4, { state: 'closed' }) } }).verdict,
    ).toEqual({ kind: 'drop' });
  });

  test("a lane's wait reason holds the run before its blockers are read", () => {
    const queued = run();
    const ambiguous: FactoryWaitReason = { kind: 'lane-ambiguous', blockers: [], detail: 'a, b' };
    const { verdict, asked } = decide(pass([queued]), queued, {
      bases: { [queued.id]: { wait: ambiguous } },
    });
    expect(verdict).toEqual({ kind: 'wait', waitReason: ambiguous });
    expect(asked.map((need) => need.fact)).toEqual(['proof-ready', 'issue', 'base']);
  });

  test("the enabler's account usage limit holds every queued run, before any read", () => {
    const issueRun = run();
    const trigger = run({ issueNumber: null, source: 'schedule' });
    const resetsAt = '2026-11-30T14:40:00.000Z';
    const p = pass([issueRun, trigger], { accountLimit: { resetsAt } });
    for (const queued of [issueRun, trigger]) {
      const { verdict, asked } = decide(p, queued, {});
      expect(verdict).toEqual(waits({ kind: 'account-limit', blockers: [], detail: resetsAt }));
      expect(asked).toEqual([]);
    }
    // An unknown reset time leaves the detail out.
    expect(
      decide(pass([issueRun], { accountLimit: { resetsAt: null } }), issueRun, {}).verdict,
    ).toEqual(waits({ kind: 'account-limit', blockers: [] }));
  });

  // Issue #823: the factory kept starting issues whose checks could not run either.
  test("a GitHub limit on the repository's CI holds new runs, trigger runs too, before any read", () => {
    const issueRun = run();
    const trigger = run({ issueNumber: null, source: 'schedule' });
    const p = pass([issueRun, trigger], {
      ciLimit: { causes: ['actions-budget', 'artifact-quota'] },
    });
    for (const queued of [issueRun, trigger]) {
      const { verdict, asked } = decide(p, queued, {});
      expect(verdict).toEqual(
        waits({ kind: 'ci-limit', blockers: [], detail: 'actions-budget, artifact-quota' }),
      );
      expect(asked).toEqual([]);
    }
  });

  test('a GitHub limit does not hold a run that started before and is back in the queue', () => {
    const withThreads = run({ threadIds: ['t-1'] });
    const withPullRequest = run({ issueNumber: 11, prUrl: `https://github.com/${REPO}/pull/9` });
    const p = pass([withThreads, withPullRequest], { ciLimit: { causes: ['billing'] } });
    expect(decide(p, withThreads, {}).verdict).toMatchObject({ kind: 'start' });
    expect(decide(p, withPullRequest, {}).verdict).toMatchObject({ kind: 'start' });
  });

  test("the account's usage limit is said before a GitHub limit", () => {
    const queued = run();
    const p = pass([queued], {
      accountLimit: { resetsAt: null },
      ciLimit: { causes: ['billing'] },
    });
    expect(decide(p, queued, {}).verdict).toEqual(waits({ kind: 'account-limit', blockers: [] }));
  });

  // Issue #799.
  test("the account's usage at the threshold holds new runs, trigger runs too, before any read", () => {
    const issueRun = run();
    const trigger = run({ issueNumber: null, source: 'schedule' });
    const resetsAt = '2026-11-30T14:40:00.000Z';
    const p = pass([issueRun, trigger], { usageHold: { resetsAt } });
    for (const queued of [issueRun, trigger]) {
      const { verdict, asked } = decide(p, queued, {});
      expect(verdict).toEqual(waits({ kind: 'account-usage', blockers: [], detail: resetsAt }));
      expect(asked).toEqual([]);
    }
    expect(
      decide(pass([issueRun], { usageHold: { resetsAt: null } }), issueRun, {}).verdict,
    ).toEqual(waits({ kind: 'account-usage', blockers: [] }));
  });

  test("the account's usage does not hold a run that started before", () => {
    const withThreads = run({ threadIds: ['t-1'] });
    const withPullRequest = run({ issueNumber: 11, prUrl: `https://github.com/${REPO}/pull/9` });
    const p = pass([withThreads, withPullRequest], { usageHold: { resetsAt: null } });
    expect(decide(p, withThreads, {}).verdict).toMatchObject({ kind: 'start' });
    expect(decide(p, withPullRequest, {}).verdict).toMatchObject({ kind: 'start' });
  });

  test("the limits that already stop agents or CI are said before the account's usage", () => {
    const queued = run();
    const usageHold = { resetsAt: null };
    const limited = pass([queued], { usageHold, accountLimit: { resetsAt: null } });
    expect(decide(limited, queued, {}).verdict).toMatchObject({
      waitReason: { kind: 'account-limit' },
    });
    const noCi = pass([queued], { usageHold, ciLimit: { causes: ['billing'] } });
    expect(decide(noCi, queued, {}).verdict).toMatchObject({ waitReason: { kind: 'ci-limit' } });
  });

  test('a base incident holds only the runs on that branch', () => {
    const onA = run();
    const onB = run({ issueNumber: 11 });
    const p = pass([onA, onB], { incidents: { 'feature/a': 'red' } });
    const bases = {
      [onA.id]: { branch: 'feature/a', lane: 'a' },
      [onB.id]: { branch: 'feature/b', lane: 'b' },
    };
    expect(decide(p, onA, { bases }).verdict).toMatchObject(
      waits({ kind: 'base-incident', blockers: [], detail: 'feature/a' }),
    );
    expect(decide(p, onB, { bases }).verdict).toMatchObject({ kind: 'start' });
  });

  test.each([
    ['not sent', [], 'blocker-not-sent'],
    ['in progress', [run({ issueNumber: 7, state: 'working' })], 'blocker-in-progress'],
    [
      'waiting for a person',
      [run({ issueNumber: 7, state: 'waiting_human' })],
      'blocker-waiting-merge',
    ],
    ['failed', [run({ issueNumber: 7, state: 'failed' })], 'blocker-failed'],
  ] as const)('a blocker %s holds the run', (_name, others, kind) => {
    const queued = run();
    const { verdict } = decide(pass([queued, ...others]), queued, {
      blockers: { 10: [blocker(7)] },
    });
    expect(verdict).toMatchObject(waits({ kind, blockers: [7] }));
  });

  test('a merged or closed blocker holds nothing; unreadable blockers do', () => {
    const queued = run();
    const merged = run({ issueNumber: 7, state: 'merged' });
    expect(
      decide(pass([queued, merged]), queued, { blockers: { 10: [blocker(7)] } }).verdict,
    ).toMatchObject({ kind: 'start' });
    expect(
      decide(pass([queued]), queued, { blockers: { 10: [blocker(7, { open: false })] } }).verdict,
    ).toMatchObject({ kind: 'start' });
    expect(decide(pass([queued]), queued, { blockers: { 10: null } }).verdict).toMatchObject(
      waits({ kind: 'blockers-unreadable', blockers: [] }),
    );
  });

  test('two queued issues blocking each other wait as circular, each blocker read once', () => {
    const a = run({ issueNumber: 10 });
    const b = run({ issueNumber: 11 });
    const { verdict, asked } = decide(pass([a, b]), a, {
      blockers: { 10: [blocker(11)], 11: [blocker(10)] },
    });
    expect(verdict).toMatchObject(waits({ kind: 'circular', blockers: [11] }));
    expect(asked.filter((need) => need.fact === 'blockers')).toEqual([
      { fact: 'blockers', issue: 10 },
      { fact: 'blockers', issue: 11 },
    ]);
  });

  describe('a blocker on another branch (factory-lanes D5)', () => {
    const lane: AdmissionBase = { branch: 'feature/a', lane: 'a' };

    test('its merge not in the base yet holds the run; asked after the own branch', () => {
      const queued = run();
      const merged = run({ id: 'blk', issueNumber: 7, state: 'merged', baseBranch: 'main' });
      const { verdict, asked } = decide(pass([queued, merged]), queued, {
        bases: { [queued.id]: lane },
        blockers: { 10: [blocker(7, { open: false })] },
        mergeIn: { [mergeInKey('blk', 'feature/a')]: false },
      });
      expect(verdict).toMatchObject(waits({ kind: 'blocker-on-other-branch', blockers: [7] }));
      expect(asked).toEqual([
        { fact: 'proof-ready', flowName: 'issue-to-merge' },
        { fact: 'issue', issue: 10, runId: queued.id },
        { fact: 'base', run: queued, issue: issue(10) },
        { fact: 'own-branch' },
        { fact: 'blockers', issue: 10 },
        { fact: 'merge-in', run: merged, branch: 'feature/a' },
      ]);
    });

    test('its merge in the base lets the run start', () => {
      const queued = run();
      const merged = run({ id: 'blk', issueNumber: 7, state: 'merged', baseBranch: 'main' });
      const { verdict } = decide(pass([queued, merged]), queued, {
        bases: { [queued.id]: lane },
        blockers: { 10: [blocker(7, { open: false })] },
        mergeIn: { [mergeInKey('blk', 'feature/a')]: true },
      });
      expect(verdict).toMatchObject({ kind: 'start', base: lane });
    });

    test('a blocker still working on another branch holds it without a merge read', () => {
      const queued = run();
      const working = run({ id: 'blk', issueNumber: 7, state: 'working', baseBranch: 'main' });
      const { verdict, asked } = decide(pass([queued, working]), queued, {
        bases: { [queued.id]: lane },
        blockers: { 10: [blocker(7)] },
      });
      expect(verdict).toMatchObject(waits({ kind: 'blocker-on-other-branch', blockers: [7] }));
      expect(asked.some((need) => need.fact === 'merge-in')).toBe(false);
    });

    // Moved from factory-watcher.test.ts.
    test("merged into the factory's own branch: a lane's issue waits for its next sync", () => {
      const queued = run();
      const merged = run({ id: 'blk', issueNumber: 40, state: 'merged', baseBranch: 'dev' });
      const { verdict } = decide(pass([queued, merged], { dependencies: 'stack' }), queued, {
        ownBranch: 'dev',
        bases: { [queued.id]: lane },
        blockers: { 10: [blocker(40, { open: false })] },
        mergeIn: { [mergeInKey('blk', 'feature/a')]: false },
      });
      expect(verdict).toMatchObject(waits({ kind: 'blocker-on-other-branch', blockers: [40] }));
    });

    // Moved from factory-watcher.test.ts.
    test('a blocker still working in another lane is not stacked on', () => {
      const queued = run();
      const reviewing = run({
        id: 'blk',
        issueNumber: 40,
        state: 'reviewing',
        baseBranch: 'feature/b',
        lane: 'b',
        prUrl: 'https://github.com/o/r/pull/400',
      });
      const { verdict } = decide(pass([queued, reviewing], { dependencies: 'stack' }), queued, {
        ownBranch: 'dev',
        bases: { [queued.id]: lane },
        blockers: { 10: [blocker(40)] },
      });
      expect(verdict).toEqual(waits({ kind: 'blocker-on-other-branch', blockers: [40] }));
    });

    test('a blocker from before runs recorded a base counts as on the own branch', () => {
      const queued = run();
      const old = run({ id: 'blk', issueNumber: 7, state: 'merged', baseBranch: null });
      const { verdict } = decide(pass([queued, old]), queued, {
        bases: { [queued.id]: { branch: 'main', lane: null } },
        blockers: { 10: [blocker(7, { open: false })] },
      });
      expect(verdict).toMatchObject({ kind: 'start' });
    });

    test("such an old blocker, not in the lane yet, holds the lane's issue", () => {
      const queued = run();
      const old = run({ id: 'blk', issueNumber: 7, state: 'merged', baseBranch: null });
      const { verdict } = decide(pass([queued, old]), queued, {
        bases: { [queued.id]: lane },
        blockers: { 10: [blocker(7, { open: false })] },
        mergeIn: { [mergeInKey('blk', 'feature/a')]: false },
      });
      expect(verdict).toMatchObject(waits({ kind: 'blocker-on-other-branch', blockers: [7] }));
    });

    test("another repository's blocker is not taken for our run of the same number", () => {
      const queued = run();
      const ours = run({ id: 'blk', issueNumber: 7, state: 'merged', baseBranch: 'main' });
      const { verdict, asked } = decide(pass([queued, ours]), queued, {
        bases: { [queued.id]: lane },
        blockers: { 10: [blocker(7, { repo: 'o/other' })] },
      });
      expect(verdict).toMatchObject(waits({ kind: 'blocker-other-repo', blockers: [7] }));
      expect(asked.some((need) => need.fact === 'merge-in')).toBe(false);
    });

    test('an old blocker is not held against a lane while the own branch is unreadable', () => {
      const queued = run();
      const old = run({ id: 'blk', issueNumber: 7, state: 'merged', baseBranch: null });
      const { verdict, asked } = decide(pass([queued, old]), queued, {
        bases: { [queued.id]: lane },
        ownBranch: null,
        blockers: { 10: [blocker(7, { open: false })] },
      });
      expect(verdict).toMatchObject({ kind: 'start' });
      expect(asked.some((need) => need.fact === 'merge-in')).toBe(false);
    });

    test('a run whose own base is unknown compares no branches', () => {
      const queued = run();
      const merged = run({ id: 'blk', issueNumber: 7, state: 'merged', baseBranch: 'main' });
      const { verdict, asked } = decide(pass([queued, merged]), queued, {
        bases: { [queued.id]: { branch: null, lane: null } },
        blockers: { 10: [blocker(7, { open: false })] },
      });
      expect(verdict).toMatchObject({ kind: 'start' });
      expect(asked.some((need) => need.fact === 'merge-in')).toBe(false);
    });

    test('each merged blocker is read on its own: one in the lane does not cover another', () => {
      const queued = run();
      const synced = run({ id: 'in', issueNumber: 7, state: 'merged', baseBranch: 'main' });
      const missing = run({ id: 'out', issueNumber: 8, state: 'merged', baseBranch: 'main' });
      const { verdict, asked } = decide(pass([queued, synced, missing]), queued, {
        bases: { [queued.id]: lane },
        blockers: { 10: [blocker(7, { open: false }), blocker(8, { open: false })] },
        mergeIn: { 'in:feature/a': true, 'out:feature/a': false },
      });
      expect(verdict).toMatchObject(waits({ kind: 'blocker-on-other-branch', blockers: [8] }));
      expect(asked.filter((need) => need.fact === 'merge-in')).toHaveLength(2);
    });
  });

  describe('stacking (factory-integration D10)', () => {
    const blockerRun = () =>
      run({
        id: 'blk',
        issueNumber: 7,
        state: 'waiting_ci',
        prUrl: 'https://github.com/o/r/pull/70',
      });

    test('with dependencies: stack, one blocker in flight with a pull request: start on it', () => {
      const queued = run();
      const { verdict } = decide(pass([queued, blockerRun()], { dependencies: 'stack' }), queued, {
        blockers: { 10: [blocker(7)] },
      });
      expect(verdict).toMatchObject({
        kind: 'start',
        stackedOn: { runId: 'blk', issueNumber: 7, retargeted: false },
      });
    });

    test("a send's own choice wins over the factory's setting", () => {
      const stacks = run({ requestedRoute: { dependencies: 'stack' } });
      expect(
        decide(pass([stacks, blockerRun()]), stacks, { blockers: { 10: [blocker(7)] } }).verdict,
      ).toMatchObject({ kind: 'start', stackedOn: { runId: 'blk' } });
      const waiting = run({ requestedRoute: { dependencies: 'wait' } });
      expect(
        decide(pass([waiting, blockerRun()], { dependencies: 'stack' }), waiting, {
          blockers: { 10: [blocker(7)] },
        }).verdict,
      ).toMatchObject(waits({ kind: 'blocker-in-progress', blockers: [7] }));
    });

    test('with dependencies: wait, the same run waits', () => {
      const queued = run();
      const { verdict } = decide(pass([queued, blockerRun()]), queued, {
        blockers: { 10: [blocker(7)] },
      });
      expect(verdict).toMatchObject(waits({ kind: 'blocker-in-progress', blockers: [7] }));
    });
  });

  describe('likely paths (factory-agent-roles D5)', () => {
    const working = (over: Partial<FactoryRunView> = {}) =>
      run({ issueNumber: 80, state: 'working', triage: triaged(['src/a.ts']), ...over });

    test('paths a run in progress works on hold the run', () => {
      const queued = run({ triage: triaged(['src/a.ts']) });
      const { verdict } = decide(pass([queued, working()]), queued);
      expect(verdict).toMatchObject(waits({ kind: 'paths-overlap', blockers: [80] }));
    });

    test('a run with a pull request waits for no paths', () => {
      const queued = run({ triage: triaged(['src/a.ts']), prUrl: 'https://github.com/o/r/pull/9' });
      expect(decide(pass([queued, working()]), queued).verdict).toMatchObject({ kind: 'start' });
    });

    test('a run parked for an approval keeps its paths with the setting on', () => {
      const queued = run({ triage: triaged(['src/a.ts']) });
      const parked = working({
        state: 'waiting_human',
        failureReason: 'high risk',
        prUrl: 'https://github.com/o/r/pull/80',
        completedAt: new Date(NOW - 60 * 60 * 1000).toISOString(),
      });
      expect(decide(pass([queued, parked]), queued).verdict).toMatchObject({ kind: 'start' });
      expect(
        decide(pass([queued, parked], { holdPathsAwaitingApproval: true }), queued).verdict,
      ).toMatchObject(waits({ kind: 'paths-awaiting-approval', blockers: [80] }));
    });
  });

  // openspec factory-stack-on-path-overlap (#661): with `stack`, a path overlap with
  // one run whose pull request is open builds on it instead of on the base.
  describe('stacking on a path overlap', () => {
    const PR = 'https://github.com/o/r/pull/80';
    const queued = () => run({ triage: triaged(['src/a.ts']) });
    const other = (over: Partial<FactoryRunView> = {}) =>
      run({
        id: 'ovl',
        issueNumber: 80,
        state: 'waiting_ci',
        prUrl: PR,
        baseBranch: 'main',
        triage: triaged(['src/a.ts']),
        ...over,
      });
    const stack = { dependencies: 'stack' as const };

    test('the overlapping run opened its pull request: start on its branch', () => {
      const q = queued();
      expect(decide(pass([q, other()], stack), q).verdict).toMatchObject({
        kind: 'start',
        base: { branch: 'main', lane: null },
        stackedOn: { runId: 'ovl', issueNumber: 80, retargeted: false },
      });
    });

    test('the overlapping run is parked with its pull request open: start on it, not the base', () => {
      const q = queued();
      const parked = other({ state: 'waiting_human', failureReason: 'CI blocked' });
      expect(decide(pass([q, parked], stack), q).verdict).toMatchObject({
        kind: 'start',
        stackedOn: { runId: 'ovl' },
      });
      // With `wait`, as before: the parked run holds nothing, and the run starts on the base.
      expect(decide(pass([q, parked]), q).verdict).toMatchObject({
        kind: 'start',
        stackedOn: null,
      });
    });

    test("a send's own choice wins over the factory's setting", () => {
      const q = run({ triage: triaged(['src/a.ts']), requestedRoute: { dependencies: 'stack' } });
      expect(decide(pass([q, other()]), q).verdict).toMatchObject({
        kind: 'start',
        stackedOn: { runId: 'ovl' },
      });
    });

    test('with dependencies: wait, it waits as before', () => {
      const q = queued();
      expect(decide(pass([q, other()]), q).verdict).toMatchObject(
        waits({ kind: 'paths-overlap', blockers: [80] }),
      );
    });

    test('the overlapping run is still changing files without a pull request: wait', () => {
      const q = queued();
      expect(
        decide(pass([q, other({ state: 'working', prUrl: null })], stack), q).verdict,
      ).toMatchObject(waits({ kind: 'paths-overlap', blockers: [80] }));
    });

    test('two overlapping runs with open pull requests: wait for both', () => {
      const q = queued();
      const second = other({
        id: 'ovl2',
        issueNumber: 81,
        prUrl: 'https://github.com/o/r/pull/81',
      });
      expect(decide(pass([q, other(), second], stack), q).verdict).toMatchObject(
        waits({ kind: 'paths-overlap', blockers: [80, 81] }),
      );
    });

    test('a run on another base branch is not stacked on', () => {
      const q = queued();
      expect(decide(pass([q, other({ baseBranch: 'dev' })], stack), q).verdict).toMatchObject(
        waits({ kind: 'paths-overlap', blockers: [80] }),
      );
    });

    test('a run that recorded no base ran on the factory branch, and is stacked on', () => {
      const q = queued();
      expect(decide(pass([q, other({ baseBranch: null })], stack), q).verdict).toMatchObject({
        kind: 'start',
        stackedOn: { runId: 'ovl' },
      });
    });

    test('a stack is at most two deep', () => {
      const link = (id: string, issueNumber: number, on: string | null) =>
        run({
          id,
          issueNumber,
          state: 'waiting_ci',
          prUrl: `https://github.com/o/r/pull/${issueNumber}`,
          baseBranch: 'main',
          stackedOn: on ? { runId: on, issueNumber: 1, branch: 'b', retargeted: false } : null,
        });
      const q = queued();
      // #80 on #79: #13 makes it two deep.
      const twoDeep = [
        q,
        other({ stackedOn: { runId: 'r79', issueNumber: 79, branch: 'b', retargeted: false } }),
        link('r79', 79, null),
      ];
      expect(decide(pass(twoDeep, stack), q).verdict).toMatchObject({
        kind: 'start',
        stackedOn: { runId: 'ovl' },
      });
      // #80 on #79 on #78: three deep, it waits.
      const threeDeep = [
        q,
        other({ stackedOn: { runId: 'r79', issueNumber: 79, branch: 'b', retargeted: false } }),
        link('r79', 79, 'r78'),
        link('r78', 78, null),
      ];
      expect(decide(pass(threeDeep, stack), q).verdict).toMatchObject(
        waits({ kind: 'paths-overlap', blockers: [80] }),
      );
      // A link that was retargeted (its run's blocker merged) ends the chain.
      const retargeted = [
        q,
        other({ stackedOn: { runId: 'r79', issueNumber: 79, branch: 'b', retargeted: false } }),
        link('r79', 79, 'r78'),
        link('r78', 78, null),
      ];
      retargeted[2] = {
        ...retargeted[2]!,
        stackedOn: { ...retargeted[2]!.stackedOn!, retargeted: true },
      };
      expect(decide(pass(retargeted, stack), q).verdict).toMatchObject({
        kind: 'start',
        stackedOn: { runId: 'ovl' },
      });
    });

    test('a run parked for a high-risk approval is never built on', () => {
      const q = queued();
      const parked = other({
        state: 'waiting_human',
        failureReason: 'high risk',
        completedAt: new Date(NOW - 60 * 60 * 1000).toISOString(),
      });
      expect(
        decide(pass([q, parked], { ...stack, holdPathsAwaitingApproval: true }), q).verdict,
      ).toMatchObject(waits({ kind: 'paths-awaiting-approval', blockers: [80] }));
    });

    test('a run stacked on its blocker waits for another overlap instead of stacking twice', () => {
      const q = queued();
      const blk = run({
        id: 'blk',
        issueNumber: 7,
        state: 'waiting_ci',
        prUrl: 'https://github.com/o/r/pull/70',
      });
      expect(
        decide(pass([q, blk, other()], stack), q, { blockers: { 10: [blocker(7)] } }).verdict,
      ).toMatchObject(waits({ kind: 'paths-overlap', blockers: [80] }));
    });
  });

  describe('a trigger run (no issue)', () => {
    test('starts on its recorded base, or the own branch, reading nothing else', () => {
      const recorded = run({ issueNumber: null, baseBranch: 'dev' });
      expect(decide(pass([recorded]), recorded)).toEqual({
        verdict: { kind: 'start', base: { branch: 'dev', lane: null }, stackedOn: null },
        asked: [],
      });
      const fresh = run({ issueNumber: null });
      expect(decide(pass([fresh]), fresh, { ownBranch: 'main' })).toEqual({
        verdict: { kind: 'start', base: { branch: 'main', lane: null }, stackedOn: null },
        asked: [{ fact: 'own-branch' }],
      });
    });

    test('waits on a base incident, and is not held by its flow being proof-ready', () => {
      const trigger = run({ issueNumber: null, baseBranch: 'main', flowName: 'custom' });
      const { verdict } = decide(pass([trigger], { incidents: { main: 'red' } }), trigger, {
        proofReady: { custom: false },
      });
      expect(verdict).toEqual(waits({ kind: 'base-incident', blockers: [], detail: 'main' }));
    });
  });
});

describe('a round', () => {
  test('gives the verdicts decided so far with the fact it needs next', () => {
    const queue = [run({ issueNumber: 1 }), run({ issueNumber: 2 })];
    const p = pass(queue);
    const { facts, read } = answer({});
    let round = planAdmissionRound(p, queue, 2, facts);
    while (round.need && round.verdicts.length === 0) {
      read(round.need);
      round = planAdmissionRound(p, queue, 2, facts);
    }
    expect(round.verdicts.map(({ run: r }) => r.issueNumber)).toEqual([1]);
    expect(round.need).toMatchObject({ fact: 'issue', issue: 2 });
    expect(round.rest.map((r) => r.issueNumber)).toEqual([2]);
  });

  test('starts at most the free slots, in queue order, and leaves the rest', () => {
    const queue = [run({ issueNumber: 1 }), run({ issueNumber: 2 }), run({ issueNumber: 3 })];
    const round = plan(pass(queue), queue, 2);
    expect(round.verdicts.map(({ run: r, verdict }) => [r.issueNumber, verdict.kind])).toEqual([
      [1, 'start'],
      [2, 'start'],
    ]);
    expect(round.rest.map((r) => r.issueNumber)).toEqual([3]);
  });

  test('a run that waits takes no slot, so the ones behind it are looked at', () => {
    const queue = [run({ issueNumber: 1 }), run({ issueNumber: 2 }), run({ issueNumber: 3 })];
    const round = plan(pass(queue), queue, 1, { blockers: { 1: [blocker(9)] } });
    expect(round.verdicts.map(({ run: r, verdict }) => [r.issueNumber, verdict.kind])).toEqual([
      [1, 'wait'],
      [2, 'start'],
    ]);
    expect(round.rest.map((r) => r.issueNumber)).toEqual([3]);
  });

  test('a queue shorter than the slots is decided whole', () => {
    const queue = [run({ issueNumber: 1 }), run({ issueNumber: 2, state: 'requested' })];
    const round = plan(pass(queue), queue, 5, { issues: { 2: 'unreadable' } });
    expect(round.verdicts.map(({ verdict }) => verdict.kind)).toEqual(['start', 'skip']);
    expect(round.rest).toEqual([]);
  });
});

describe('the labelled queue', () => {
  const labelled = (issueNumber: number) => run({ issueNumber, source: 'label' });

  test('a factory in manual mode drops every labelled run', () => {
    const sent = run({ issueNumber: 1, source: 'manual' });
    const byLabel = labelled(2);
    expect(labelledRunsOutOfAutomaticMode([sent, byLabel])).toEqual([
      { run: byLabel, reason: 'the factory is not in automatic mode' },
    ]);
  });

  test('a labelled run whose issue is no longer listed leaves, unless the page is full', () => {
    const gone = labelled(2);
    const kept = labelled(3);
    const listed = [issue(3)];
    expect(labelledQueueChanges({ waiting: [gone, kept], listed, pageSize: 100 }).drop).toEqual([
      { run: gone, reason: 'its issue lost the label or was closed' },
    ]);
    expect(labelledQueueChanges({ waiting: [gone, kept], listed, pageSize: 1 }).drop).toEqual([]);
  });

  // Covers factory-watcher.test.ts "does not take an issue carrying the on-hold label".
  test('candidates are listed issues not waiting and not on hold, in listing order', () => {
    const changes = labelledQueueChanges({
      waiting: [labelled(2)],
      listed: [issue(5), issue(2), issue(4, { labels: [FACTORY_ON_HOLD_LABEL] }), issue(1)],
      pageSize: 100,
    });
    expect(changes.candidates).toEqual([5, 1]);
  });

  test(`an issue may be queued again until it failed ${MAX_ATTEMPTS} times`, () => {
    expect(mayQueueAgain(MAX_ATTEMPTS - 1)).toBe(true);
    expect(mayQueueAgain(MAX_ATTEMPTS)).toBe(false);
  });
});
