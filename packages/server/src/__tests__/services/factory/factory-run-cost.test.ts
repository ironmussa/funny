/**
 * A run's cost on the migrated test DB (openspec factory-outcomes-over-time, D1).
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { eq } from 'drizzle-orm';

import { backfillEndedRunCosts, runCost } from '../../../services/factory/runs/factory-run-cost.js';
import { createFactoryRunsRepository } from '../../../services/factory/runs/factory-runs.js';
import { createFactorySettingsService } from '../../../services/factory/settings/factory-settings.js';
import { createTestDb, seedProject, seedThread } from '../../helpers/test-db.js';

let testDb: ReturnType<typeof createTestDb>;
let factoryId: string;
const runs = () => createFactoryRunsRepository();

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
  const settings = createFactorySettingsService();
  (await settings.save('alice', 'p1', { enabled: false }))._unsafeUnwrap();
  factoryId = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
});

async function threadWithCost(id: string, cost: number): Promise<void> {
  seedThread(testDb.db, { id, projectId: 'p1', userId: 'alice' });
  const { threads } = await import('../../../db/schema.js');
  testDb.db.update(threads).set({ cost }).where(eq(threads.id, id)).run();
}

async function startRun(threadIds: string[], issueNumber = 7) {
  return (
    await runs().start({ factoryId, issueNumber, threadIds, state: 'working' })
  )._unsafeUnwrap();
}

async function storedCost(runId: string): Promise<number | null> {
  return (await runs().get(runId))._unsafeUnwrap()!.costUsd;
}

describe('runCost', () => {
  test('sums the threads; zero is not recorded', () => {
    expect(runCost([1.2, 0.3])).toBeCloseTo(1.5);
    expect(runCost([0, 0])).toBeNull();
    expect(runCost([])).toBeNull();
  });
});

describe('a run keeps its cost', () => {
  test('an old row, and a run still working, read as not recorded', async () => {
    await threadWithCost('impl', 1.2);
    const run = await startRun(['impl']);
    expect(await storedCost(run.id)).toBeNull();
  });

  test('an implementing and a review thread are summed when it ends, and kept after deletion', async () => {
    await threadWithCost('impl', 1.2);
    await threadWithCost('rev', 0.3);
    const run = await startRun(['impl']);
    await runs().update(run.id, {
      roleThreads: [{ role: 'review', threadId: 'rev', startedAt: '2026-12-01T00:00:00.000Z' }],
    });
    (await runs().updateInFlight(run.id, { state: 'merged' }))._unsafeUnwrap();
    expect(await storedCost(run.id)).toBeCloseTo(1.5);

    const { threads } = await import('../../../db/schema.js');
    testDb.db.delete(threads).run();
    expect(await storedCost(run.id)).toBeCloseTo(1.5);
  });

  test('a run whose threads reported no cost is not recorded', async () => {
    await threadWithCost('impl', 0);
    const run = await startRun(['impl']);
    (await runs().updateInFlight(run.id, { state: 'failed' }))._unsafeUnwrap();
    expect(await storedCost(run.id)).toBeNull();
  });

  test('a run that ends, is retried and ends again holds the cumulative cost', async () => {
    await threadWithCost('impl', 0.8);
    const run = await startRun(['impl']);
    (await runs().updateInFlight(run.id, { state: 'failed' }))._unsafeUnwrap();
    expect(await storedCost(run.id)).toBeCloseTo(0.8);

    expect((await runs().reopen(run, ['impl'], { anySlot: true }))._unsafeUnwrap()).toBe(
      'reopened',
    );
    await threadWithCost('impl-2', 0);
    const { threads } = await import('../../../db/schema.js');
    testDb.db.update(threads).set({ cost: 1.3 }).where(eq(threads.id, 'impl')).run();
    (await runs().updateInFlight(run.id, { state: 'merged' }))._unsafeUnwrap();
    expect(await storedCost(run.id)).toBeCloseTo(1.3);
  });
});

describe('backfillEndedRunCosts', () => {
  test('two passes write once; a run without threads stays not recorded', async () => {
    await threadWithCost('impl', 2);
    const withThreads = await startRun(['impl'], 7);
    const without = await startRun(['gone'], 8);
    const { factoryRuns } = await import('../../../db/schema.js');
    // Ended before the column existed: no cost written.
    testDb.db
      .update(factoryRuns)
      .set({ state: 'merged', completedAt: '2026-12-01T00:00:00.000Z' })
      .run();

    expect(await backfillEndedRunCosts()).toBe(1);
    expect(await backfillEndedRunCosts()).toBe(0);
    expect(await storedCost(withThreads.id)).toBe(2);
    expect(await storedCost(without.id)).toBeNull();
  });
});
