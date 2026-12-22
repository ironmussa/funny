/**
 * The runs the thread lists show on their threads (`activeForOwner`): a run
 * that ended without a merge (failed, stopped, no change) stays listed for a
 * while, so its thread does not read as done; a merged one does not; real
 * test DB.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { eq } from 'drizzle-orm';

import { factoryRuns } from '../../../db/schema.js';
import { createFactoryRunsRepository } from '../../../services/factory/runs/factory-runs.js';
import { createFactorySettingsService } from '../../../services/factory/settings/factory-settings.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

const NOW = Date.parse('2026-11-23T23:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

let testDb: ReturnType<typeof createTestDb>;

async function factoryFor(userId: string, projectId: string): Promise<string> {
  const settings = createFactorySettingsService();
  (await settings.save(userId, projectId, { enabled: true }))._unsafeUnwrap();
  const found = await settings.factoryId(userId, projectId);
  if (found.isErr() || !found.value) throw new Error('no factory id');
  return found.value;
}

describe('activeForOwner', () => {
  beforeEach(async () => {
    testDb = createTestDb();
    const { setConnection } = await import('../../../db/index.js');
    setConnection({
      db: testDb.db,
      schema: testDb.schema,
      sqlite: testDb.sqlite,
      mode: 'sqlite',
      close: async () => testDb.sqlite.close(),
    });
    seedProject(testDb.db, { id: 'p1', userId: 'alice' });
  });

  test('lists in-flight runs and runs ended without a merge lately, not merged or old ones', async () => {
    const factoryId = await factoryFor('alice', 'p1');
    const runs = createFactoryRunsRepository();
    const ended = async (
      issueNumber: number,
      state: 'failed' | 'stopped' | 'no_change' | 'merged',
      endedAgo: number,
    ) => {
      const run = (
        await runs.start({
          factoryId,
          issueNumber,
          threadIds: [`t-${issueNumber}`],
          state: 'working',
        })
      )._unsafeUnwrap();
      testDb.db
        .update(factoryRuns)
        .set({ state, completedAt: new Date(NOW - endedAgo).toISOString() })
        .where(eq(factoryRuns.id, run.id))
        .run();
      return run;
    };
    await runs.start({ factoryId, issueNumber: 1, threadIds: ['t-1'], state: 'waiting_ci' });
    await ended(2, 'failed', DAY);
    await ended(3, 'stopped', DAY);
    await ended(4, 'no_change', DAY);
    await ended(5, 'merged', DAY);
    await ended(6, 'stopped', 30 * DAY);
    await runs.start({ factoryId, issueNumber: 7, threadIds: [], state: 'requested' });

    const listed = (await runs.activeForOwner('alice', NOW))._unsafeUnwrap();
    expect(listed.map((r) => r.issueNumber).sort()).toEqual([1, 2, 3, 4]);
    expect((await runs.activeForOwner('bob', NOW))._unsafeUnwrap()).toEqual([]);
  });
});

// Security audit: `_` in a repository's name matched any character.
test('mergedSince lists the merges of exactly that repository', async () => {
  testDb = createTestDb();
  const { setConnection } = await import('../../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  seedProject(testDb.db, { id: 'p1', userId: 'alice' });
  const factoryId = await factoryFor('alice', 'p1');
  const runs = createFactoryRunsRepository();
  const at = new Date(NOW).toISOString();
  for (const [issueNumber, repo] of [
    [1, 'Acme/my_repo'],
    [2, 'acme/my-repo'],
    [3, 'acme/my_repo2'],
  ] as const) {
    const run = (await runs.start({ factoryId, issueNumber }))._unsafeUnwrap();
    testDb.db
      .update(factoryRuns)
      .set({ state: 'merged', completedAt: at, prUrl: `https://github.com/${repo}/pull/9` })
      .where(eq(factoryRuns.id, run.id))
      .run();
  }
  const merged = (await runs.mergedSince('acme/my_repo', at))._unsafeUnwrap();
  expect(merged.map((run) => run.issueNumber)).toEqual([1]);
});

describe('listOpen', () => {
  beforeEach(async () => {
    testDb = createTestDb();
    const { setConnection } = await import('../../../db/index.js');
    setConnection({
      db: testDb.db,
      schema: testDb.schema,
      sqlite: testDb.sqlite,
      mode: 'sqlite',
      close: async () => testDb.sqlite.close(),
    });
    seedProject(testDb.db, { id: 'p1', userId: 'alice' });
  });

  test("reads only the factory's runs that have not ended", async () => {
    const factoryId = await factoryFor('alice', 'p1');
    const runs = createFactoryRunsRepository();
    const start = async (issueNumber: number, state: string) => {
      const run = (
        await runs.start({
          factoryId,
          issueNumber,
          threadIds: [`t-${issueNumber}`],
          state: 'working',
        })
      )._unsafeUnwrap();
      testDb.db.update(factoryRuns).set({ state }).where(eq(factoryRuns.id, run.id)).run();
      return run.id;
    };
    const working = await start(1, 'working');
    const parked = await start(2, 'waiting_human');
    await start(3, 'merged');
    await start(4, 'failed');
    await start(5, 'stopped');

    const open = (await runs.listOpen(factoryId))._unsafeUnwrap();

    expect(open.map((run) => run.id).sort()).toEqual([working, parked].sort());
  });
});

// openspec factory-stack-on-path-overlap D2 (#661): a run that stacks reads the runs
// parked with their pull request open, whatever parked them, for their paths.
describe('parkedWithPullRequest', () => {
  beforeEach(async () => {
    testDb = createTestDb();
    const { setConnection } = await import('../../../db/index.js');
    setConnection({
      db: testDb.db,
      schema: testDb.schema,
      sqlite: testDb.sqlite,
      mode: 'sqlite',
      close: async () => testDb.sqlite.close(),
    });
    seedProject(testDb.db, { id: 'p1', userId: 'alice' });
  });

  test('lists the waiting_human runs with a pull request, for any reason, and no other', async () => {
    const factoryId = await factoryFor('alice', 'p1');
    const runs = createFactoryRunsRepository();
    const parked = async (issueNumber: number, prUrl: string | null, failureReason: string) => {
      const run = (
        await runs.start({
          factoryId,
          issueNumber,
          threadIds: [`t-${issueNumber}`],
          state: 'working',
        })
      )._unsafeUnwrap();
      testDb.db
        .update(factoryRuns)
        .set({ state: 'waiting_human', prUrl, failureReason })
        .where(eq(factoryRuns.id, run.id))
        .run();
    };
    await parked(1, 'https://github.com/o/r/pull/1', 'CI blocked');
    await parked(2, 'https://github.com/o/r/pull/2', 'high risk');
    await parked(3, null, 'review failed');
    await runs.start({ factoryId, issueNumber: 4, threadIds: ['t-4'], state: 'waiting_ci' });

    const listed = (await runs.parkedWithPullRequest(factoryId))._unsafeUnwrap();
    expect(listed.map((r) => r.issueNumber).sort()).toEqual([1, 2]);
  });
});
