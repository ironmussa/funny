/**
 * A run whose step's thread its runner interrupted says it waits for the
 * runner (`runner-interrupted`), keeping its state and step: a compare-and-set
 * that never overwrites another reason or touches a run that is not in
 * flight; real test DB.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { decodeFactoryRunReason } from '@funny/shared/contracts/factory';
import { eq } from 'drizzle-orm';

import { factoryRuns } from '../../../db/schema.js';
import { createFactoryRunsRepository } from '../../../services/factory/runs/factory-runs.js';
import { createFactorySettingsService } from '../../../services/factory/settings/factory-settings.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

let testDb: ReturnType<typeof createTestDb>;

async function factoryFor(userId: string, projectId: string): Promise<string> {
  const settings = createFactorySettingsService();
  (await settings.save(userId, projectId, { enabled: true }))._unsafeUnwrap();
  const found = await settings.factoryId(userId, projectId);
  if (found.isErr() || !found.value) throw new Error('no factory id');
  return found.value;
}

describe('noteRunnerWait', () => {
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

  test('a working run says it waits for the runner, keeps its state, and stops saying it', async () => {
    const factoryId = await factoryFor('alice', 'p1');
    const runs = createFactoryRunsRepository();
    const run = (
      await runs.start({ factoryId, issueNumber: 1, threadIds: ['t-1'], state: 'working' })
    )._unsafeUnwrap();

    expect((await runs.noteRunnerWait(run.id, true))._unsafeUnwrap()).toBe(true);
    const waiting = (await runs.get(run.id))._unsafeUnwrap();
    expect(waiting?.state).toBe('working');
    expect(decodeFactoryRunReason(waiting?.failureReason ?? null)).toEqual({
      kind: 'runner-interrupted',
    });

    expect((await runs.noteRunnerWait(run.id, false))._unsafeUnwrap()).toBe(true);
    const back = (await runs.get(run.id))._unsafeUnwrap();
    expect(back?.state).toBe('working');
    expect(back?.failureReason).toBeNull();
  });

  test('never overwrites another reason, and never touches a run that is not in flight', async () => {
    const factoryId = await factoryFor('alice', 'p1');
    const runs = createFactoryRunsRepository();
    const failed = (
      await runs.start({ factoryId, issueNumber: 2, threadIds: ['t-2'], state: 'working' })
    )._unsafeUnwrap();
    testDb.db
      .update(factoryRuns)
      .set({ state: 'failed', failureReason: 'The agent could not start.' })
      .where(eq(factoryRuns.id, failed.id))
      .run();

    expect((await runs.noteRunnerWait(failed.id, true))._unsafeUnwrap()).toBe(false);
    expect((await runs.noteRunnerWait(failed.id, false))._unsafeUnwrap()).toBe(false);
    const after = (await runs.get(failed.id))._unsafeUnwrap();
    expect(after?.state).toBe('failed');
    expect(after?.failureReason).toBe('The agent could not start.');
  });
});

describe('noteAccountLimitWait (factory-account-limit-pause)', () => {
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

  test('a run in flight says it waits for the limit with its reset, keeps its state, and stops saying it', async () => {
    const factoryId = await factoryFor('alice', 'p1');
    const runs = createFactoryRunsRepository();
    const run = (
      await runs.start({ factoryId, issueNumber: 1, threadIds: ['t-1'], state: 'triaging' })
    )._unsafeUnwrap();

    const resetsAt = '2026-12-15T19:40:00.000Z';
    expect((await runs.noteAccountLimitWait(run.id, { resetsAt }))._unsafeUnwrap()).toBe(true);
    const waiting = (await runs.get(run.id))._unsafeUnwrap();
    expect(waiting?.state).toBe('triaging');
    expect(decodeFactoryRunReason(waiting?.failureReason ?? null)).toEqual({
      kind: 'account-limit',
      resetsAt,
    });
    // A later limit replaces the earlier one.
    expect((await runs.noteAccountLimitWait(run.id, { resetsAt: null }))._unsafeUnwrap()).toBe(
      true,
    );

    expect((await runs.noteAccountLimitWait(run.id, null))._unsafeUnwrap()).toBe(true);
    const back = (await runs.get(run.id))._unsafeUnwrap();
    expect(back?.state).toBe('triaging');
    expect(back?.failureReason).toBeNull();
  });

  test('never overwrites another reason, and never clears one', async () => {
    const factoryId = await factoryFor('alice', 'p1');
    const runs = createFactoryRunsRepository();
    const run = (
      await runs.start({ factoryId, issueNumber: 2, threadIds: ['t-2'], state: 'working' })
    )._unsafeUnwrap();
    (await runs.noteRunnerWait(run.id, true))._unsafeUnwrap();

    expect((await runs.noteAccountLimitWait(run.id, { resetsAt: null }))._unsafeUnwrap()).toBe(
      false,
    );
    expect((await runs.noteAccountLimitWait(run.id, null))._unsafeUnwrap()).toBe(false);
    expect(
      decodeFactoryRunReason((await runs.get(run.id))._unsafeUnwrap()?.failureReason ?? null),
    ).toEqual({
      kind: 'runner-interrupted',
    });
  });
});
