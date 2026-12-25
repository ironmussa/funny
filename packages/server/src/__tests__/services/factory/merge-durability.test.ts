/**
 * Merge durability (openspec factory-outcomes-over-time, D5/D6): the signal
 * rule, the store's compare-and-set, and the watcher's sweep over a fake host
 * on the migrated test DB.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import {
  createMergeChecksStore,
  durabilityFiguresOf,
  signalOf,
  type MergeReadings,
} from '../../../services/factory/durability/index.js';
import {
  sweepMergeDurability,
  type DurabilityHost,
} from '../../../services/factory/engine/factory-durability-sweep.js';
import type { BranchCommit, IssueActivity } from '../../../services/factory/host/index.js';
import { createFactoryRunsRepository } from '../../../services/factory/runs/factory-runs.js';
import { createFactorySettingsService } from '../../../services/factory/settings/factory-settings.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

const DAY = 24 * 60 * 60 * 1000;
const MERGED_AT = '2026-12-01T10:00:00.000Z';
const MERGED = Date.parse(MERGED_AT);
const at = (days: number) => new Date(MERGED + days * DAY).toISOString();

const MERGE = {
  mergedAt: MERGED_AT,
  watchUntil: at(14),
  mergeSha: 'abc1234def5678abc1234def5678abc1234def56',
  issueNumber: 33,
  prNumber: 34,
};

const quiet: IssueActivity = { reopenedAt: null, referencedBy: [] };
const readings = (over: Partial<MergeReadings> = {}): MergeReadings => ({
  issue: quiet,
  pullRequest: quiet,
  commits: [],
  ...over,
});
const revertCommit = (days: number, message: string): BranchCommit => ({
  sha: `rev-${days}`,
  message,
  committedAt: at(days),
});

describe('signalOf', () => {
  test('the issue reopened 2 days after the merge', () => {
    expect(signalOf(MERGE, readings({ issue: { ...quiet, reopenedAt: at(2) } }))).toEqual({
      signal: 'reopened',
      ref: '33',
      at: at(2),
    });
  });

  test('a git revert of the merge commit, and GitHub revert button text', () => {
    const git = revertCommit(1, 'Revert "fix"\n\nThis reverts commit abc1234def5678.');
    expect(signalOf(MERGE, readings({ commits: [git] }))?.signal).toBe('reverted');
    const button = revertCommit(1, 'Revert "fix (#34)" (#40)\n\nReverts o/r#34');
    expect(signalOf(MERGE, readings({ commits: [button] }))).toMatchObject({
      signal: 'reverted',
      ref: 'rev-1',
    });
    const other = revertCommit(1, 'Revert "x"\n\nThis reverts commit 9999999.\nReverts o/r#340');
    expect(signalOf(MERGE, readings({ commits: [other] }))).toBeNull();
  });

  test('a follow-up issue that mentions the pull request 5 days later', () => {
    const pullRequest = { ...quiet, referencedBy: [{ issueNumber: 50, createdAt: at(5) }] };
    expect(signalOf(MERGE, readings({ pullRequest }))).toEqual({
      signal: 'follow_up',
      ref: '50',
      at: at(5),
    });
  });

  test('a reference from before the merge, or after the 14 days, is not a signal', () => {
    const issue = {
      reopenedAt: at(15),
      referencedBy: [{ issueNumber: 49, createdAt: at(-3) }],
    };
    expect(signalOf(MERGE, readings({ issue }))).toBeNull();
  });

  test('revert and reopen at the same check: reverted', () => {
    const found = signalOf(
      MERGE,
      readings({
        issue: { ...quiet, reopenedAt: at(1) },
        commits: [revertCommit(2, 'This reverts commit abc1234.')],
      }),
    );
    expect(found?.signal).toBe('reverted');
  });

  test('a run without an issue is watched for a revert and its pull request only', () => {
    const merge = { ...MERGE, issueNumber: null };
    const pullRequest = { ...quiet, referencedBy: [{ issueNumber: 51, createdAt: at(3) }] };
    expect(signalOf(merge, readings({ issue: null, pullRequest }))?.signal).toBe('follow_up');
  });
});

describe('durabilityFiguresOf', () => {
  test('6 held, 1 reopened, 1 follow-up, 2 watching: 6 of 8 held', () => {
    const checks = [
      ...Array.from({ length: 6 }, () => ({ state: 'held' as const, signal: null })),
      { state: 'regressed' as const, signal: 'reopened' as const },
      { state: 'regressed' as const, signal: 'follow_up' as const },
      { state: 'watching' as const, signal: null },
      { state: 'watching' as const, signal: null },
    ];
    expect(durabilityFiguresOf(checks)).toEqual({
      watching: 2,
      held: 6,
      reverted: 0,
      reopened: 1,
      followUp: 1,
      heldShare: 6 / 8,
    });
  });

  test('every merge still watched: the share is not available yet; none watched: no figures', () => {
    expect(durabilityFiguresOf([{ state: 'watching', signal: null }])?.heldShare).toBeNull();
    expect(durabilityFiguresOf([])).toBeNull();
  });
});

// ── The store and the sweep, on the migrated test DB ──────────────────────

let factoryId: string;
const runs = () => createFactoryRunsRepository();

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
  seedProject(testDb.db, { id: 'p1', userId: 'alice' });
  const settings = createFactorySettingsService();
  (await settings.save('alice', 'p1', { enabled: false }))._unsafeUnwrap();
  factoryId = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
});

/** A run of issue `issue` that merged at `mergedAt` (as commit `mergeSha`, when the run kept it). */
async function mergedRun(
  issue: number,
  mergedAt: string,
  mergeSha: string | null = 'abc1234def5678abc1234def5678abc1234def56',
) {
  const run = (
    await runs().start({ factoryId, issueNumber: issue, threadIds: [], state: 'working' })
  )._unsafeUnwrap();
  await runs().update(run.id, {
    prUrl: `https://github.com/o/r/pull/${issue + 1}`,
    mergeSha,
  });
  const { db } = await import('../../../db/index.js');
  const { factoryRuns } = await import('../../../db/schema.js');
  const { eq } = await import('drizzle-orm');
  await db
    .update(factoryRuns)
    .set({ state: 'merged', completedAt: mergedAt, baseBranch: 'main' })
    .where(eq(factoryRuns.id, run.id));
  return run.id;
}

function fakeHost(over: Partial<DurabilityHost> = {}) {
  const calls: string[] = [];
  const host: DurabilityHost = {
    activitySince: (_reader, number) => {
      calls.push(`activity ${number}`);
      return okAsync(quiet);
    },
    commitsSince: (_reader, branch) => {
      calls.push(`commits ${branch}`);
      return okAsync([]);
    },
    defaultBranch: () => okAsync('main'),
    ...over,
  };
  return { host, calls };
}

const reader = { repo: 'o/r', ownerId: 'alice', projectId: 'p1' };

describe('the merge checks store', () => {
  test('two writers record one result, and a final result is never rewritten', async () => {
    const runId = await mergedRun(33, MERGED_AT);
    const store = createMergeChecksStore();
    expect((await store.startWatches(factoryId, MERGED + DAY))._unsafeUnwrap()).toBe(1);
    expect((await store.startWatches(factoryId, MERGED + DAY))._unsafeUnwrap()).toBe(0);

    const signal = { signal: 'reopened' as const, ref: '33', at: at(2) };
    const first = await store.finish(runId, { state: 'regressed', signal }, MERGED + 3 * DAY);
    const second = await store.finish(runId, { state: 'regressed', signal }, MERGED + 3 * DAY);
    expect([first._unsafeUnwrap(), second._unsafeUnwrap()]).toEqual([true, false]);
    expect((await store.finish(runId, { state: 'held' }, MERGED + 15 * DAY))._unsafeUnwrap()).toBe(
      false,
    );
    const row = (await store.forRuns([runId]))._unsafeUnwrap().get(runId);
    expect(row).toMatchObject({ state: 'regressed', signal: 'reopened', signalRef: '33' });
  });

  test('a merge from 2 months before is never watched', async () => {
    await mergedRun(33, at(-60));
    expect((await createMergeChecksStore().startWatches(factoryId, MERGED))._unsafeUnwrap()).toBe(
      0,
    );
  });
});

describe('sweepMergeDurability', () => {
  test('backfill: a merge from 5 days ago is watched, and a reopening 2 days ago counts', async () => {
    const now = MERGED + 5 * DAY;
    const runId = await mergedRun(33, MERGED_AT);
    const { host } = fakeHost({
      activitySince: (_reader, number) =>
        okAsync(number === 33 ? { ...quiet, reopenedAt: at(3) } : quiet),
    });
    const report = await sweepMergeDurability({ host, now: () => now }, { factoryId, reader });
    expect(report).toMatchObject({ started: 1, checked: 1, regressed: 1 });
    const row = (await createMergeChecksStore().forRuns([runId]))._unsafeUnwrap().get(runId);
    expect(row).toMatchObject({ state: 'regressed', signal: 'reopened', watchUntil: at(14) });
  });

  test('nothing for a day: still watching, checked again an hour later, one commit listing per branch', async () => {
    await mergedRun(33, MERGED_AT);
    await mergedRun(40, at(0.5));
    const { host, calls } = fakeHost();
    const now = MERGED + DAY;
    const report = await sweepMergeDurability({ host, now: () => now }, { factoryId, reader });
    expect(report).toMatchObject({ started: 2, checked: 2, regressed: 0, held: 0 });
    expect(calls.filter((call) => call.startsWith('commits'))).toEqual(['commits main']);
    // Not due again within the hour.
    const again = await sweepMergeDurability(
      { host, now: () => now + 30 * 60 * 1000 },
      { factoryId, reader },
    );
    expect(again.checked).toBe(0);
  });

  // Regression: 25 watched merges, read one by one, held the factory's tick for 20 s.
  test('reads several merges at once, but never many', async () => {
    for (let i = 0; i < 12; i++) await mergedRun(100 + i * 10, MERGED_AT);
    let reading = 0;
    let most = 0;
    const { host } = fakeHost({
      activitySince: () => {
        reading += 1;
        most = Math.max(most, reading);
        const read = new Promise<typeof quiet>((resolve) =>
          setTimeout(() => {
            reading -= 1;
            resolve(quiet);
          }, 1),
        );
        return ResultAsync.fromSafePromise(read);
      },
    });
    const report = await sweepMergeDurability(
      { host, now: () => MERGED + DAY },
      { factoryId, reader },
    );
    expect(report).toMatchObject({ checked: 12, failed: 0 });
    expect(most).toBe(5);
  });

  test('the server was down past the 14 days: one check, inside the window, then held', async () => {
    const runId = await mergedRun(33, MERGED_AT);
    const { host } = fakeHost({
      // A reopening after the 14 days is not a signal of this merge.
      activitySince: (_reader, number) =>
        okAsync(number === 33 ? { ...quiet, reopenedAt: at(15) } : quiet),
    });
    const store = createMergeChecksStore();
    await store.startWatches(factoryId, MERGED + DAY);
    const report = await sweepMergeDurability(
      { host, store, now: () => MERGED + 16 * DAY },
      { factoryId, reader },
    );
    expect(report).toMatchObject({ checked: 1, held: 1 });
    expect((await store.forRuns([runId]))._unsafeUnwrap().get(runId)?.state).toBe('held');
  });

  test('a run that did not keep its merge commit: the commit is read once, and its git revert counts', async () => {
    // The merge step stores no merge commit on the run, so the watch reads it.
    const runId = await mergedRun(33, MERGED_AT, null);
    const asked: number[] = [];
    const { host } = fakeHost({
      mergeCommit: (_reader, number) => {
        asked.push(number);
        return okAsync(MERGE.mergeSha);
      },
      commitsSince: () =>
        okAsync([revertCommit(2, `Revert "fix"\n\nThis reverts commit ${MERGE.mergeSha}.`)]),
    });
    const store = createMergeChecksStore();
    const report = await sweepMergeDurability(
      { host, store, now: () => MERGED + 3 * DAY },
      { factoryId, reader },
    );
    expect(report).toMatchObject({ checked: 1, regressed: 1 });
    expect(asked).toEqual([34]);
    const row = (await store.forRuns([runId]))._unsafeUnwrap().get(runId);
    expect(row).toMatchObject({ state: 'regressed', signal: 'reverted', mergeSha: MERGE.mergeSha });
  });

  test('a failed read records nothing and leaves the watch for the next check', async () => {
    const runId = await mergedRun(33, MERGED_AT);
    const { host } = fakeHost({
      commitsSince: () => errAsync({ kind: 'transient', message: 'down' }),
    });
    await createMergeChecksStore().startWatches(factoryId, MERGED + DAY);
    const report = await sweepMergeDurability(
      { host, now: () => MERGED + 16 * DAY },
      { factoryId, reader },
    );
    expect(report).toMatchObject({ checked: 1, failed: 1, held: 0 });
    const row = (await createMergeChecksStore().forRuns([runId]))._unsafeUnwrap().get(runId);
    expect(row?.state).toBe('watching');
  });

  test('a regressed result changes nothing on the run', async () => {
    const runId = await mergedRun(33, MERGED_AT);
    const before = (await runs().get(runId))._unsafeUnwrap()!;
    const { host } = fakeHost({
      activitySince: () => okAsync({ ...quiet, reopenedAt: at(1) }),
    });
    await sweepMergeDurability({ host, now: () => MERGED + 2 * DAY }, { factoryId, reader });
    const after = (await runs().get(runId))._unsafeUnwrap()!;
    expect(after).toEqual(before);
  });
});
