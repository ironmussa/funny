/**
 * The merge queue's steps when the host fails or is slow (openspec
 * factory-integration D4): a commit that could not be built whole is never the
 * one CI answers for, a failed read counts as "moved", never as "unchanged",
 * and nothing a batch made is left behind.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { errAsync, okAsync } from 'neverthrow';

import type { FactoryLandingHost } from '../../../services/factory/host/index.js';
import {
  createMergeQueue,
  type MergeQueueDeps,
  type QueueMember,
} from '../../../services/factory/landing/factory-merge-queue.js';
import { createFactoryBatchesRepository } from '../../../services/factory/landing/store/factory-batches-store.js';
import { createFakeHost, type FakeHostOptions } from '../../helpers/fake-integration.js';
import { createTestDb } from '../../helpers/test-db.js';

const down = (message: string) => errAsync({ kind: 'transient' as const, message });
const BRANCHES = { staging: 's', queue: 'q', label: 'Batch 1' };

beforeEach(async () => {
  const testDb = createTestDb();
  const { setConnection } = await import('../../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
});

function setup(
  options: {
    host?: FakeHostOptions;
    /** Host calls that answer something else. */
    calls?: Partial<FactoryLandingHost>;
    deps?: Partial<MergeQueueDeps>;
  } = {},
) {
  const fake = createFakeHost(options.host);
  const host: FactoryLandingHost = { ...fake.as('alice'), ...options.calls };
  const members = [1, 2].map((number): QueueMember => {
    fake.heads.set(number, `h${number}`);
    return {
      holder: null,
      runId: `r${number}`,
      factoryId: 'f1',
      userId: 'alice',
      projectId: 'p1',
      prNumber: number,
      headSha: `h${number}`,
      repo: 'o/r',
      baseBranch: 'main',
      method: 'squash',
    };
  });
  const batches = createFactoryBatchesRepository();
  const queue = createMergeQueue({
    batches,
    providerFor: () => host,
    hold: async () => null,
    signal: new AbortController().signal,
    pollMs: 1,
    ...options.deps,
  });
  // A base has one batch at a time, so a test that asks twice gets the same one.
  const batch = async () =>
    (await batches.active('o/r', 'main'))._unsafeUnwrap() ??
    (
      await batches.start({ repo: 'o/r', baseBranch: 'main', leaderRunId: 'r1', members })
    )._unsafeUnwrap()!;
  return { fake, host, members, queue, batches, batch };
}

describe('building the commit to test', () => {
  test('any call that fails is an error, never a commit without a member', async () => {
    const ok = okAsync(undefined);
    const failures: Array<[string, Partial<FactoryLandingHost>]> = [
      ['staging', { setBranch: () => down('staging') }],
      ['merge', { mergeRefInto: () => down('merge') }],
      ['commit', { sameTreeCommit: () => down('commit') }],
      ['queue', { setBranch: (_repo, name) => (name === 'q' ? down('queue') : ok) }],
    ];
    for (const [error, calls] of failures) {
      const { queue, host, members } = setup({ calls });
      expect(await queue.build(host, members, BRANCHES, 'B0')).toEqual({ error });
    }
  });

  test('when every member conflicts nothing is tested: the base itself, no queue branch', async () => {
    const { queue, host, members, fake } = setup({
      calls: { mergeRefInto: () => okAsync({ kind: 'conflict' }) },
    });
    expect(await queue.build(host, members, BRANCHES, 'B0')).toEqual({
      sha: 'B0',
      merged: [],
      conflicted: members,
    });
    expect(fake.branches.has('q')).toBe(false);
  });

  test('a member the base already has is tested with the others', async () => {
    const { queue, host, members, fake } = setup();
    fake.push('main', 'h2');
    const built = await queue.build(host, members, BRANCHES, fake.branches.get('main')!);
    if ('error' in built) throw new Error(built.error);
    expect(built.merged).toEqual(members);
    expect(fake.contentOf(built.sha)).toEqual(['h1', 'h2']);
    expect(fake.branches.get('q')).toBe(built.sha);
  });
});

describe('waiting for CI', () => {
  test('a check that cannot run there is unknown, not red', async () => {
    const { queue, host } = setup({
      calls: { checks: () => okAsync({ kind: 'blocked', checks: [], sha: 'x' }) },
    });
    expect(await queue.waitVerdict(host, 'o/r', 'x', ['test'])).toEqual({
      kind: 'unknown',
      why: 'a check could not run on the queue branch',
    });
  });

  test('CI that does not finish in time is unknown', async () => {
    const { queue, host } = setup({ host: { ci: () => 'pending' }, deps: { ciTimeoutMs: 5 } });
    const verdict = await queue.waitVerdict(host, 'o/r', 'B0', []);
    expect(verdict).toEqual({ kind: 'unknown', why: 'CI did not finish on the queue branch' });
  });

  test('no check yet is waited for while the grace lasts', async () => {
    const { queue, host, fake } = setup({
      host: { ci: (_content, times) => (times < 3 ? 'none' : 'green') },
      deps: { noChecksGraceMs: 60_000 },
    });
    expect(await queue.waitVerdict(host, 'o/r', 'B0', [])).toEqual({ kind: 'green' });
    expect(fake.checked.size).toBe(1);
  });

  test('a check that is running is not taken for no CI, whatever the grace', async () => {
    const { queue, host } = setup({
      host: { ci: (_content, times) => (times < 5 ? 'pending' : 'green') },
      deps: { noChecksGraceMs: 0 },
    });
    expect(await queue.waitVerdict(host, 'o/r', 'B0', [])).toEqual({ kind: 'green' });
  });

  test('a read that fails is read again', async () => {
    let reads = 0;
    const { queue, host } = setup({
      calls: { checks: () => (++reads < 3 ? down('502') : okAsync({ kind: 'green' })) },
    });
    expect(await queue.waitVerdict(host, 'o/r', 'x', [])).toEqual({ kind: 'green' });
    expect(reads).toBe(3);
  });

  test('a stopped run waits no more', async () => {
    const { queue, host } = setup({ deps: { signal: AbortSignal.abort() } });
    expect(await queue.waitVerdict(host, 'o/r', 'x', [])).toEqual({
      kind: 'unknown',
      why: 'the run was stopped',
    });
  });
});

describe('the checks to expect', () => {
  test('come from the members while the base cannot be read', async () => {
    const names = (sha: string) => (sha === 'h1' ? okAsync(['lint']) : down('no checks'));
    for (const calls of [
      { branchHead: () => down('no base') },
      { branchHead: () => okAsync('B0') },
    ] satisfies Array<Partial<FactoryLandingHost>>) {
      const { queue, host, members } = setup({
        calls: { ...calls, checkNames: (_repo, sha) => names(sha) },
      });
      expect(await queue.expectedChecks(host, members, [])).toEqual(['lint']);
    }
  });
});

describe('whether the batch is still what was tested', () => {
  test('an unmoved base and open heads are', async () => {
    const { queue, host, members } = setup();
    expect(await queue.stillAsTested(host, members, 'B0')).toEqual({ baseMoved: false, moved: [] });
  });

  test('what cannot be read has moved', async () => {
    const { queue, host, members } = setup({
      calls: { branchHead: () => down('x'), pullRequestMergeability: () => down('x') },
    });
    expect(await queue.stillAsTested(host, members, 'B0')).toEqual({
      baseMoved: true,
      moved: members,
    });
  });

  test('a pull request closed on the same head has moved', async () => {
    const { queue, host, members } = setup({
      calls: {
        pullRequestMergeability: (_repo, number) =>
          okAsync({
            state: number === 2 ? 'closed' : 'open',
            headSha: `h${number}`,
            mergeable: true,
          }),
      },
    });
    expect((await queue.stillAsTested(host, members, 'B0')).moved).toEqual([members[1]!]);
  });
});

describe('landing', () => {
  test('a merge call that fails stops there, naming the member and why', async () => {
    const attempted: number[] = [];
    const { queue, members } = setup({
      calls: {
        mergePullRequest: (_repo, number) => {
          attempted.push(number);
          return down('502');
        },
      },
    });
    expect(await queue.land(members)).toEqual({
      landed: [],
      refused: { member: members[0]!, reason: '502' },
      left: null,
    });
    expect(attempted).toEqual([1]);
  });
});

describe('the tree after the merges', () => {
  async function mismatches(calls: Partial<FactoryLandingHost>) {
    const reported: string[][] = [];
    const { queue, host, batch } = setup({
      calls,
      deps: { onTreeMismatch: async (_batch, landed) => void reported.push(landed) },
    });
    await queue.checkTree(host, await batch(), 'tested', ['r1']);
    return reported;
  }

  test('is reported only when both were read and differ', async () => {
    const tree = (sha: string) => (sha === 'tested' ? 'a' : 'b');
    expect(await mismatches({ treeOf: (_repo, sha) => okAsync(tree(sha)) })).toEqual([['r1']]);
    expect(await mismatches({ treeOf: () => okAsync('a') })).toEqual([]);
    expect(await mismatches({ branchHead: () => down('x') })).toEqual([]);
    for (const unread of ['tested', 'B0']) {
      const treeOf = (_repo: string, sha: string) =>
        sha === unread ? down('x') : okAsync(tree(sha));
      expect(await mismatches({ treeOf })).toEqual([]);
    }
  });

  test('a mismatch nobody listens to is no error', async () => {
    const { queue, host, batch } = setup({ calls: { treeOf: (_repo, sha) => okAsync(sha) } });
    await queue.checkTree(host, await batch(), 'tested', ['r1']);
  });
});

describe('testing members apart', () => {
  test('records the commit and its verdict, and removes its branches', async () => {
    for (const ci of ['green', 'red'] as const) {
      const { queue, host, members, batches, batch, fake } = setup({ host: { ci: () => ci } });
      const row = await batch();
      const result = await queue.testApart(host, row, members, 'B0', [], 'h0');
      expect(result).toMatchObject({ verdict: { kind: ci }, members, conflicted: [] });

      const [attempt] = (await batches.attemptsOf(row.id))._unsafeUnwrap();
      expect(attempt).toMatchObject({
        state: ci,
        members: ['r1', 'r2'],
        sha: [...fake.checked][0]!,
        branch: `${row.queueBranch}-h0`,
      });
      expect([...fake.branches.keys()]).toEqual(['main']);
      (await batches.move(row.id, 'abandon'))._unsafeUnwrap();
    }
  });

  test('a commit that could not be built blames nobody and leaves nothing behind', async () => {
    const { queue, host, members, batches, batch, fake } = setup({
      calls: { sameTreeCommit: () => down('502') },
    });
    const row = await batch();
    expect(await queue.testApart(host, row, members, 'B0', [], 'h0')).toEqual({
      verdict: { kind: 'unknown', why: '502' },
      members,
      conflicted: [],
    });
    const [attempt] = (await batches.attemptsOf(row.id))._unsafeUnwrap();
    expect(attempt).toMatchObject({ state: 'abandoned', sha: null });
    expect([...fake.branches.keys()]).toEqual(['main']);
  });
});
