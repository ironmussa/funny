/**
 * A run's `merge` leading a batch (openspec factory-integration 4.2, 4.4,
 * 4.4b): each member settled with the output its own flow reads, and the
 * rules that keep a base branch on the serial path: GitHub's merge queue when
 * it is required (read per batch), and branches that must be up to date
 * (read from the rules, or learned from a refused merge).
 */
import { describe, expect, spyOn, test } from 'bun:test';

import type { BranchRules } from '@funny/core/github-app';
import type { Batch, MemberOutcome } from '@funny/pipelines';
import { EMPTY_FACTORY_RUN_METRICS } from '@funny/shared/contracts/factory';
import { decodeFactoryRunReason } from '@funny/shared/contracts/factory-run-vocabulary';
import type { MergeOpts } from '@funny/workflows/compiler';
import { ok, okAsync } from 'neverthrow';

import * as telemetry from '../../../lib/telemetry.js';
import { mergeAsBatch } from '../../../services/factory/engine/factory-merge-batch.js';
import {
  createFactoryQueuePort,
  type FactoryQueuePort,
  type FactoryQueuePortDeps,
} from '../../../services/factory/engine/factory-queue-port.js';
import { testProvider } from '../../../services/factory/engine/factory-step-capabilities/testing.js';
import type {
  MemberVerdict,
  QueueMember,
} from '../../../services/factory/landing/factory-merge-queue.js';
import { createFactoryBatchesRepository } from '../../../services/factory/landing/store/factory-batches-store.js';
import type { FactoryRunView } from '../../../services/factory/runs/index.js';
import type { WatchedFactory } from '../../../services/factory/settings/index.js';
import { nothingHolds } from '../../helpers/factory-landing-fake.js';
import { createFakeHost } from '../../helpers/fake-integration.js';
import { createTestDb } from '../../helpers/test-db.js';

const member = (n: number, holder: string | null): QueueMember => ({
  holder,
  runId: `r${n}`,
  factoryId: 'f1',
  userId: 'alice',
  projectId: 'p1',
  prNumber: n,
  headSha: `h${n}`,
  repo: 'o/r',
  baseBranch: 'main',
  method: 'squash',
});

/** A gate's batch of the members `r2..` that records how each was settled. */
function gateBatch(n: number) {
  const settled = new Map<string, MemberOutcome>();
  const batch: Batch = {
    members: Array.from({ length: n }, (_, i) => ({
      holder: `r${i + 2}/merge/1`,
      input: {},
      state: 'pending' as const,
    })),
    settle: (holder, outcome) => {
      settled.set(holder, outcome);
    },
  };
  return { batch, settled };
}

/** A queue whose batch ends with `verdicts`, recording what it wrote on the runs. */
function fakeQueue(
  verdicts: Record<string, MemberVerdict>,
  batchable = true,
  culprit: string | null = null,
) {
  const written: string[] = [];
  const queue: FactoryQueuePort = {
    culpritHold: async () => culprit,
    memberOf: async (runId, holder) => member(Number(runId.slice(1)), holder),
    batchable: async () => batchable,
    lead: async () => ({
      verdicts: new Map(Object.entries(verdicts)),
      result: {
        summary: '',
        landed: [],
        culprits: [],
        requeued: [],
        flake: false,
        partialLanding: false,
      },
      stats: { size: 5, attempts: 2, durationMs: 1000 },
    }),
    recordMerged: async (m) => {
      written.push(`merged ${m.runId}`);
    },
    deleteMergedBranch: async () => undefined,
    recordStats: async (m) => {
      written.push(`stats ${m.runId}`);
    },
    recordHeld: async (m, verdict) => {
      written.push(`held ${m.runId}: ${verdict.holdReason ?? verdict.reason}`);
    },
  };
  return { queue, written };
}

const gates = { requireReview: true, requireRegressionProof: true };

const at = '2026-11-30T00:00:00.000Z';

/** A run whose review, risk class and proof all cover its head `h<n>`. */
function readyRun(runId: string, over: Partial<FactoryRunView> = {}): FactoryRunView {
  const sha = `h${runId.slice(1)}`;
  return {
    id: runId,
    issueNumber: 7,
    factoryId: 'f1',
    // A batch member is in its merge step.
    state: 'merging',
    reviews: [{ sha, verdict: 'pass', findings: [], reviewedAt: at }],
    risk: { headSha: sha, level: 'low', reasons: [] },
    mergeApproval: null,
    regressionProof: { headSha: sha, verdict: 'pass', ranAt: at, allowsMerge: true },
    metrics: EMPTY_FACTORY_RUN_METRICS,
    ...over,
  } as FactoryRunView;
}

describe('mergeAsBatch', () => {
  test('each member is settled with the outcome its merge step would have had', async () => {
    const { batch, settled } = gateBatch(4);
    const { queue, written } = fakeQueue({
      r1: { kind: 'merged', sha: 'L1' },
      r2: { kind: 'merged', sha: 'L2' },
      r3: { kind: 'sent_back', why: 'checks', feedback: 'test fails' },
      r4: {
        kind: 'held',
        reason: 'the review of commit h4 did not pass',
        holdReason: 'review failed',
      },
      r5: { kind: 'requeued', why: 'head moved' },
    });
    const own = await mergeAsBatch({ queue, batch, self: member(1, null), gates });
    expect(own).toEqual({ kind: 'merged', sha: 'L1' });
    expect(settled.get('r2/merge/1')).toEqual({
      status: 'succeeded',
      output: { output: 'merged', json: { outcome: 'merged', sha: 'L2', batched: true } },
    });
    // The member's merge loop reads `merge.json.outcome = "sent_back"`.
    expect(settled.get('r3/merge/1')).toEqual({
      status: 'succeeded',
      output: {
        output: 'sent_back',
        json: { outcome: 'sent_back', why: 'checks', feedback: 'test fails' },
      },
    });
    expect(settled.get('r4/merge/1')).toEqual({
      status: 'failed',
      error: 'Not merged: the review of commit h4 did not pass.',
    });
    expect(settled.get('r5/merge/1')).toEqual({ status: 'requeued' });
    expect(written).toEqual([
      'stats r2',
      'merged r2',
      'stats r3',
      'stats r4',
      'held r4: review failed',
      'stats r5',
    ]);
  });

  test('a branch that does not allow batches: every member waits again, the leader goes serial', async () => {
    const { batch, settled } = gateBatch(2);
    const { queue } = fakeQueue({ r1: { kind: 'merged', sha: 'L1' } }, false);
    expect(await mergeAsBatch({ queue, batch, self: member(1, null), gates })).toBeNull();
    expect([...settled.values()]).toEqual([{ status: 'requeued' }, { status: 'requeued' }]);
  });

  // Found in the E2E: alone, the culprit would take the serial path and merge on its own green checks.
  test('a leader back unchanged after it was a culprit waits for a person, alone or not', async () => {
    for (const batchable of [true, false]) {
      const { batch, settled } = gateBatch(2);
      const { queue } = fakeQueue({}, batchable, 'commit h1 made a merge queue batch fail before');
      expect(await mergeAsBatch({ queue, batch, self: member(1, null), gates })).toEqual({
        kind: 'held',
        reason: 'commit h1 made a merge queue batch fail before',
      });
      expect([...settled.values()]).toEqual([{ status: 'requeued' }, { status: 'requeued' }]);
    }
  });
});

describe('which base branches batch', () => {
  /** A port over a host whose rules are `rules()` now. */
  function port(rules: () => BranchRules) {
    const host = createFakeHost({ rules });
    return createFactoryQueuePort({
      batches: createFactoryBatchesRepository(),
      run: async () => null,
      factory: async () => null,
      record: async () => undefined,
      integrationFor: (owner) => host.as(owner.userId),
      ...nothingHolds,
      signal: new AbortController().signal,
    });
  }
  const open: BranchRules = { mergeQueue: false, requiredChecks: [], upToDate: null };

  test("GitHub's merge queue, read per batch: once required, it is used instead", async () => {
    let rules = open;
    const queue = port(() => rules);
    const leader = { ...member(1, null), repo: 'o/queue-switch' };
    expect(await queue.batchable(leader)).toBe(true);
    rules = { ...open, mergeQueue: true };
    expect(await queue.batchable(leader)).toBe(false);
  });

  test('a repository whose CI does not run on the queue branches keeps the serial path', async () => {
    const host = createFakeHost();
    const portWith = (workflows: string[] | null) =>
      createFactoryQueuePort({
        batches: createFactoryBatchesRepository(),
        run: async () => null,
        factory: async () => null,
        record: async () => undefined,
        integrationFor: (owner) => host.as(owner.userId),
        ...nothingHolds,
        workflows: async () => workflows,
        signal: new AbortController().signal,
      });
    const prOnly = 'on:\n  pull_request:\n  push:\n    branches: [main]\n';
    expect(await portWith([prOnly]).batchable({ ...member(1, null), repo: 'o/pr-only' })).toBe(
      false,
    );
    expect(await portWith(null).batchable({ ...member(1, null), repo: 'o/unreadable' })).toBe(
      false,
    );
    expect(await portWith(['on: push\n']).batchable({ ...member(1, null), repo: 'o/push' })).toBe(
      true,
    );
  });

  test('a branch that requires pull requests to be up to date gets batches of one', async () => {
    const queue = port(() => ({ ...open, upToDate: true }));
    expect(await queue.batchable({ ...member(1, null), repo: 'o/strict' })).toBe(false);
  });

  test('an unreadable up-to-date rule is learned from a partial landing and remembered', async () => {
    const testDb = createTestDb();
    const { setConnection } = await import('../../../db/index.js');
    setConnection({
      db: testDb.db,
      schema: testDb.schema,
      sqlite: testDb.sqlite,
      mode: 'sqlite',
      close: async () => testDb.sqlite.close(),
    });
    // GitHub refuses #2 after #1 landed: what a branch that must be up to date does.
    const host = createFakeHost({ refuse: new Set([2]) });
    const members = [1, 2].map((n) => {
      host.heads.set(n, `h${n}`);
      return { ...member(n, n === 1 ? null : `r${n}/merge/1`), repo: 'o/learned' };
    });
    const queue = createFactoryQueuePort({
      batches: createFactoryBatchesRepository(),
      run: async (runId) => readyRun(runId),
      factory: async () => null,
      record: async () => undefined,
      integrationFor: (owner) => host.as(owner.userId),
      ...nothingHolds,
      signal: new AbortController().signal,
      pollMs: 1,
    });
    expect(await queue.batchable(members[0]!)).toBe(true);
    const outcome = await queue.lead(
      members,
      { requireReview: false, requireRegressionProof: false },
      () => false,
    );
    expect(outcome.result.partialLanding).toBe(true);
    expect(await queue.batchable(members[0]!)).toBe(false);
  });

  // Found in the E2E: the agent left the culprit as it was, and it was batched again.
  test('a commit isolated as the cause of a red batch, back unchanged, waits for a person', async () => {
    const testDb = createTestDb();
    const { setConnection } = await import('../../../db/index.js');
    setConnection({
      db: testDb.db,
      schema: testDb.schema,
      sqlite: testDb.sqlite,
      mode: 'sqlite',
      close: async () => testDb.sqlite.close(),
    });
    const batches = createFactoryBatchesRepository();
    const repo = 'o/culprit';
    const culprit = { ...member(1, null), repo };
    const other = { ...member(2, 'r2/merge/1'), repo };
    // An earlier batch named r1 at h1 the culprit.
    const earlier = (
      await batches.start({
        repo,
        baseBranch: 'main',
        leaderRunId: 'r1',
        members: [culprit, other],
      })
    )._unsafeUnwrap()!;
    await batches.move(earlier.id, 'test');
    await batches.move(earlier.id, 'retest');
    await batches.move(earlier.id, 'bisect');
    await batches.move(earlier.id, 'split', {
      result: {
        summary: 'Red batch of 2: bisected.',
        landed: [],
        culprits: ['r1'],
        requeued: ['r2'],
        flake: false,
        partialLanding: false,
      },
    });
    expect((await batches.culpritAt(repo, 'r1', 'h1'))._unsafeUnwrap()).toBe(true);
    // A new commit is a new change: it may be batched again.
    expect((await batches.culpritAt(repo, 'r1', 'h1-fixed'))._unsafeUnwrap()).toBe(false);
    expect((await batches.culpritAt(repo, 'r2', 'h2'))._unsafeUnwrap()).toBe(false);

    const host = createFakeHost();
    host.heads.set(1, 'h1');
    host.heads.set(2, 'h2');
    const queue = createFactoryQueuePort({
      batches,
      run: async (runId) => readyRun(runId),
      factory: async () => null,
      record: async () => undefined,
      integrationFor: (owner) => host.as(owner.userId),
      ...nothingHolds,
      signal: new AbortController().signal,
      pollMs: 1,
    });
    const outcome = await queue.lead(
      [culprit, other],
      { requireReview: false, requireRegressionProof: false },
      () => false,
    );
    expect(outcome.verdicts.get('r1')).toEqual({
      kind: 'held',
      reason: expect.stringContaining('made a merge queue batch fail before'),
    });
    expect(outcome.verdicts.get('r2')?.kind).toBe('merged');
  });
});

/**
 * Batch members ask the merge gate over their stored runs (openspec
 * factory-merge-gate D4): the scenarios of its spec delta, through the queue
 * port and a fake host.
 */
describe('a batch member and the merge gate', () => {
  /** Lead r1 (the leader) with r2 and r3, whose runs differ from ready by `runs`. */
  async function leadWith(
    runs: Record<string, Partial<FactoryRunView>>,
    leaderGates = gates,
    holds: Partial<Pick<FactoryQueuePortDeps, 'unhandledComments' | 'contains'>> = {},
  ) {
    const testDb = createTestDb();
    const { setConnection } = await import('../../../db/index.js');
    setConnection({
      db: testDb.db,
      schema: testDb.schema,
      sqlite: testDb.sqlite,
      mode: 'sqlite',
      close: async () => testDb.sqlite.close(),
    });
    const host = createFakeHost();
    const repo = `o/gate-${crypto.randomUUID()}`;
    const members = [1, 2, 3].map((n) => {
      host.heads.set(n, `h${n}`);
      return { ...member(n, n === 1 ? null : `r${n}/merge/1`), repo };
    });
    const recorded: Array<{ runId: string; failureReason?: string | null }> = [];
    const queue = createFactoryQueuePort({
      batches: createFactoryBatchesRepository(),
      run: async (runId) => readyRun(runId, runs[runId]),
      factory: async () => null,
      record: async (runId, input) => {
        recorded.push({ runId, failureReason: input.failureReason });
      },
      integrationFor: (owner) => host.as(owner.userId),
      ...nothingHolds,
      ...holds,
      signal: new AbortController().signal,
      pollMs: 1,
    });
    const outcome = await queue.lead(members, leaderGates, () => false);
    const kinds = Object.fromEntries([...outcome.verdicts].map(([id, v]) => [id, v.kind]));
    return { outcome, kinds, queue, members, recorded };
  }

  // The leader's own record of its members changes only on a failed settle:
  // a member stopped while the batch was tested was merged anyway.
  test('a member whose run was stopped while the batch was tested is not merged', async () => {
    const { kinds } = await leadWith({ r2: { state: 'stopped' } });
    expect(kinds).toEqual({ r1: 'merged', r2: 'requeued', r3: 'merged' });
  });

  // The batch replaces the member's own merge step, whose comments hold it skipped.
  test('a member with a review comment not acted on yet waits for a person', async () => {
    const { kinds, outcome } = await leadWith({}, gates, {
      unhandledComments: async (runId) => runId === 'r2',
    });
    expect(kinds).toEqual({ r1: 'merged', r2: 'held', r3: 'merged' });
    expect(outcome.verdicts.get('r2')).toMatchObject({ holdReason: 'pull request comments' });
  });

  test('a comment that arrives while the batch is tested keeps the member out', async () => {
    let asked = 0;
    const { kinds } = await leadWith({}, gates, {
      unhandledComments: async (runId) => runId === 'r2' && ++asked > 1,
    });
    expect(kinds.r2).toBe('requeued');
  });

  test('a member whose head lost a reviewed commit goes to its own merge step', async () => {
    const review = (sha: string) => ({
      sha,
      verdict: 'pass' as const,
      findings: [],
      reviewedAt: at,
    });
    const { kinds } = await leadWith({ r2: { reviews: [review('old'), review('h2')] } }, gates, {
      contains: async () => false,
    });
    expect(kinds).toEqual({ r1: 'merged', r2: 'requeued', r3: 'merged' });
  });

  test('a member whose head was never classified waits again; the others merge', async () => {
    const { kinds } = await leadWith({ r2: { risk: null } });
    expect(kinds).toEqual({ r1: 'merged', r2: 'requeued', r3: 'merged' });
  });

  test('a member reviewed before a base merge waits again (its own merge step carries it)', async () => {
    const { kinds } = await leadWith({
      r2: { reviews: [{ sha: 'A', verdict: 'pass', findings: [], reviewedAt: at }] },
    });
    expect(kinds).toEqual({ r1: 'merged', r2: 'requeued', r3: 'merged' });
  });

  test("a leader whose flow waives the review does not waive a member's", async () => {
    const { kinds } = await leadWith(
      { r1: { reviews: [] }, r2: { reviews: [] } },
      { requireReview: false, requireRegressionProof: true },
    );
    expect(kinds).toEqual({ r1: 'merged', r2: 'requeued', r3: 'merged' });
  });

  test('a leader with no proof of its head does not park: every member waits again', async () => {
    const { kinds, outcome } = await leadWith({ r1: { regressionProof: null } });
    expect(kinds).toEqual({ r1: 'requeued', r2: 'requeued', r3: 'requeued' });
    expect(outcome.verdicts.get('r2')).toMatchObject({
      why: expect.stringContaining("the batch's leader is not ready"),
    });
  });

  test('a member whose review failed parks with "review failed"; the batch goes on', async () => {
    const { kinds, outcome, queue, members, recorded } = await leadWith({
      r2: { reviews: [{ sha: 'h2', verdict: 'fail', findings: [], reviewedAt: at }] },
    });
    expect(kinds).toEqual({ r1: 'merged', r2: 'held', r3: 'merged' });
    const held = outcome.verdicts.get('r2');
    expect(held).toMatchObject({ holdReason: 'review failed' });
    if (held?.kind !== 'held') throw new Error('r2 was not held');
    await queue.recordHeld(members[1]!, held);
    expect(recorded.at(-1)).toEqual({ runId: 'r2', failureReason: 'review failed' });
  });

  test('a high-risk member is held unless a member approved that commit', async () => {
    const high = { headSha: 'h2', level: 'high' as const, reasons: ['touches .funny/**'] };
    const held = await leadWith({ r2: { risk: high } });
    expect(held.outcome.verdicts.get('r2')).toMatchObject({
      kind: 'held',
      holdReason: 'high risk',
    });
    const approved = await leadWith({
      r2: { risk: high, mergeApproval: { sha: 'h2', userId: 'bob', at } },
    });
    expect(approved.kinds).toEqual({ r1: 'merged', r2: 'merged', r3: 'merged' });
  });

  test('a skipped proof merges when it allows the merge; an older record does not', async () => {
    const skip = { headSha: 'h2', verdict: 'skipped' as const, ranAt: at };
    const allowed = await leadWith({ r2: { regressionProof: { ...skip, allowsMerge: true } } });
    expect(allowed.kinds).toEqual({ r1: 'merged', r2: 'merged', r3: 'merged' });
    const old = await leadWith({ r2: { regressionProof: skip } });
    expect(old.kinds).toEqual({ r1: 'merged', r2: 'requeued', r3: 'merged' });
  });
});

/**
 * What the leader's own run says when its batch holds it (#773): the `merge`
 * step of r1, leading r2, over the real queue port and a fake host.
 */
describe('a leader its batch holds', () => {
  const BLOCKED =
    'The merge queue could not test the batch: a check could not run on the queue branch.';

  /** Run r1's `merge` with r2 in its batch, whose runs differ from ready by `runs`. */
  async function mergeLeading(options: {
    runs?: Record<string, Partial<FactoryRunView>>;
    /** Every check of the queue branch is blocked: nobody can say whether the batch is good. */
    blockedCi?: boolean;
  }) {
    const testDb = createTestDb();
    const { setConnection } = await import('../../../db/index.js');
    setConnection({
      db: testDb.db,
      schema: testDb.schema,
      sqlite: testDb.sqlite,
      mode: 'sqlite',
      close: async () => testDb.sqlite.close(),
    });
    const host = createFakeHost();
    host.heads.set(1, 'h1');
    host.heads.set(2, 'h2');
    const integrationFor: FactoryQueuePortDeps['integrationFor'] = (owner) => {
      const landing = host.as(owner.userId);
      if (!options.blockedCi) return landing;
      return { ...landing, checks: () => okAsync({ kind: 'blocked' as const, checks: [] }) };
    };
    const repo = `o/leader-${crypto.randomUUID()}`;
    const prUrl = (n: number) => `https://github.com/${repo}/pull/${n}`;
    /** What each run was stored as when it was parked. */
    const parked = new Map<string, string | null | undefined>();
    const park = (runId: string, input: { state?: string; failureReason?: string | null }) => {
      if (input.state === 'waiting_human') parked.set(runId, input.failureReason);
    };
    const signal = new AbortController().signal;
    const queue = createFactoryQueuePort({
      batches: createFactoryBatchesRepository(),
      run: async (runId) =>
        readyRun(runId, { prUrl: prUrl(Number(runId.slice(1))), ...options.runs?.[runId] }),
      factory: async () => ({ id: 'f1', userId: 'alice', projectId: 'p1' }) as WatchedFactory,
      record: async (runId, input) => park(runId, input),
      integrationFor,
      ...nothingHolds,
      signal,
      pollMs: 1,
    });
    const gateRecords: unknown[] = [];
    const provider = testProvider({
      scope: {
        ...{ runId: 'r1', userId: 'alice', projectId: 'p1', repo, mode: 'local' },
        ...{ issueNumber: 7, issueTitle: 'Fix it', branch: 'factory/issue-7-r1' },
        issueUrl: `https://github.com/${repo}/issues/7`,
      },
      threadIds: ['t-impl'],
      prUrl: prUrl(1),
      launchStartedAt: null,
      findLaunched: async () => null,
      launch: async () => ok({ thread: { id: 't' }, threadId: 't', runnerId: 'r' }),
      waitThread: async () => ({ status: 'completed' as const, output: 'done' }),
      queue,
      github: {
        branchAhead: () => okAsync(true),
        commentOnIssue: () => okAsync(undefined),
        findPullRequest: () => okAsync(null),
        pullRequests: {
          prState: () => okAsync('open' as const),
          changedFiles: () => okAsync({ files: [], truncated: false }),
          publishReview: () => okAsync({ status: true }),
          baseDistance: () => okAsync({ behindBy: 0, aheadBy: 1 }),
          updateBranch: () => okAsync({ kind: 'updating' as const }),
          commitParents: () => okAsync([]),
          baseChanges: () => okAsync({ commits: [], files: [] }),
          queue: null,
          integrationFor,
          pullHead: () => okAsync({ sha: 'h1', baseRef: 'main', autoMerge: false }),
          publishProofCheck: () => okAsync(undefined),
          ciState: () => okAsync({ kind: 'green' as const }),
          merge: () =>
            okAsync({ kind: 'merged' as const, method: 'squash' as const, branchDeleted: false }),
        },
      },
      record: async (input) => park('r1', input),
      gateDecided: async (decision) => {
        if (decision.gate === 'merge') gateRecords.push(decision);
      },
      signal,
    });
    const metric = spyOn(telemetry, 'metric');
    try {
      const result = await provider.merge({
        requireReview: false,
        requireRegressionProof: false,
        execution: { batch: gateBatch(1).batch } as MergeOpts['execution'],
      });
      const holds = metric.mock.calls
        .filter(([name]) => name === 'factory.integration_event')
        .map(([, , options]) => String(options?.attributes?.event))
        .filter((event) => event.startsWith('merge_held'));
      return { result, parked, gateRecords, holds };
    } finally {
      metric.mockRestore();
    }
  }

  test('without a hold reason, its run says why, as a member of the same batch does', async () => {
    const { result, parked, gateRecords, holds } = await mergeLeading({ blockedCi: true });
    expect(result.ok).toBe(false);
    expect(parked.get('r2')).toBe(BLOCKED);
    expect(parked.get('r1')).toBe(BLOCKED);
    // The board shows the stored sentence as written.
    expect(decodeFactoryRunReason(parked.get('r1') ?? null)).toEqual({
      kind: 'message',
      text: BLOCKED,
    });
    // The sentence is for the member: what is counted and compared stays the fixed kind.
    expect(holds).toEqual(['merge_held_merge_queue']);
    expect(gateRecords).toEqual([
      { gate: 'merge', headSha: 'h1', outcome: 'hold', reason: 'merge queue' },
    ]);
  });

  test('with a hold reason, its run, the event and the gate record all keep it', async () => {
    const { parked, gateRecords, holds } = await mergeLeading({
      runs: { r1: { risk: { headSha: 'h1', level: 'high', reasons: ['a migration'] } } },
    });
    expect(parked.get('r1')).toBe('high risk');
    expect(holds).toEqual(['merge_held_high_risk']);
    expect(gateRecords).toEqual([
      { gate: 'merge', headSha: 'h1', outcome: 'hold', reason: 'high risk' },
    ]);
  });
});
