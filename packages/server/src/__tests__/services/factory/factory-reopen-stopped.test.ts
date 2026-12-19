/**
 * A member's Stop is undone only by their Retry: a take-over, a pull request
 * comment, a merge approval or CI coming back reopens a run through
 * `runs.reopen` without `retry`, which refuses a stopped run on every path
 * (a free slot, every slot taken, and back on its pull request).
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { createFactoryRunsRepository } from '../../../services/factory/runs/factory-runs.js';
import { createFactorySettingsService } from '../../../services/factory/settings/factory-settings.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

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
  (await settings.save('alice', 'p1', { enabled: false, maxConcurrent: 1 }))._unsafeUnwrap();
  factoryId = (await settings.factoryId('alice', 'p1'))._unsafeUnwrap()!;
});

async function endedRun(state: 'stopped' | 'failed', issueNumber = 7) {
  const run = (
    await runs().start({ factoryId, issueNumber, threadIds: ['impl'], state: 'working' })
  )._unsafeUnwrap();
  (await runs().updateInFlight(run.id, { state }))._unsafeUnwrap();
  return run;
}

async function stateOf(runId: string) {
  return (await runs().get(runId))._unsafeUnwrap()!.state;
}

async function takeTheOnlySlot() {
  (
    await runs().start({ factoryId, issueNumber: 99, threadIds: ['other'], state: 'working' })
  )._unsafeUnwrap();
}

describe('a stopped run', () => {
  test('is not reopened with a free slot', async () => {
    const run = await endedRun('stopped');
    expect((await runs().reopen(run, ['impl']))._unsafeUnwrap()).toBe('not-reopenable');
    expect(await stateOf(run.id)).toBe('stopped');
  });

  test('is not queued when every slot is taken', async () => {
    const run = await endedRun('stopped');
    await takeTheOnlySlot();
    expect((await runs().reopen(run, ['impl']))._unsafeUnwrap()).toBe('not-reopenable');
    expect(await stateOf(run.id)).toBe('stopped');
  });

  test('is not put back on its pull request by an approval', async () => {
    const run = await endedRun('stopped');
    expect(
      (await runs().reopen(run, ['impl'], { keepJournal: true, anySlot: true }))._unsafeUnwrap(),
    ).toBe('not-reopenable');
    expect(await stateOf(run.id)).toBe('stopped');
  });

  test("is reopened by a member's Retry, and queued when every slot is taken", async () => {
    const run = await endedRun('stopped');
    expect((await runs().reopen(run, ['impl'], { retry: true }))._unsafeUnwrap()).toBe('reopened');

    const queued = await endedRun('stopped', 8);
    expect((await runs().reopen(queued, ['impl'], { retry: true }))._unsafeUnwrap()).toBe('queued');
    expect(await stateOf(queued.id)).toBe('requested');
  });
});

describe('a failed run', () => {
  test('is still reopened without a Retry (a take-over, a comment)', async () => {
    const run = await endedRun('failed');
    expect((await runs().reopen(run, ['impl']))._unsafeUnwrap()).toBe('reopened');
  });
});
