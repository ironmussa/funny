/** Who the server may start work for when nobody asks: a schedule's tick, the factory's. */
import { beforeEach, describe, expect, test } from 'bun:test';

import { projects } from '../../db/schema.js';
import { mayStartWork } from '../../services/work-access.js';
import { createTestDb, seedProject, seedProjectMember, seedUser } from '../helpers/test-db.js';

const PAST = '2020-01-01T00:00:00.000Z';
const FUTURE = '2999-01-01T00:00:00.000Z';
let testDb: ReturnType<typeof createTestDb>;

beforeEach(async () => {
  testDb = createTestDb();
  const { setConnection } = await import('../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  seedProject(testDb.db, { id: 'p1', userId: 'owner' });
});

describe('mayStartWork', () => {
  test.each([
    ['admin', true],
    ['member', true],
    ['viewer', false],
  ])('a %s of the project: %p', async (role, allowed) => {
    seedUser(testDb.db, 'someone');
    seedProjectMember(testDb.db, { projectId: 'p1', userId: 'someone', role });
    expect(await mayStartWork('someone', 'p1')).toBe(allowed);
  });

  test('an active account without a role in the project may not', async () => {
    seedUser(testDb.db, 'stranger');
    expect(await mayStartWork('stranger', 'p1')).toBe(false);
  });

  test('the owner may, until their account is removed: the project still names them', async () => {
    expect(await mayStartWork('owner', 'p1')).toBe(false);
    seedUser(testDb.db, 'owner');
    expect(await mayStartWork('owner', 'p1')).toBe(true);
  });

  test.each([
    ['without an end', null, false],
    ['that has not ended', FUTURE, false],
    ['with an unreadable end', 'soon', false],
    ['that ended', PAST, true],
  ])('a ban %s', async (_name, banExpires, allowed) => {
    seedUser(testDb.db, 'owner', { banned: true, banExpires });
    expect(await mayStartWork('owner', 'p1')).toBe(allowed);
  });

  test('a project that is gone starts nothing', async () => {
    seedUser(testDb.db, 'owner');
    testDb.db.delete(projects).run();
    expect(await mayStartWork('owner', 'p1')).toBe(false);
  });
});
