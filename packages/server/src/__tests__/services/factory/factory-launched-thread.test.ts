/**
 * The thread an interrupted step started, found again (`findLaunchedThread`):
 * a role adopts only a read-only one, never the implementing thread it judges.
 */
import { beforeEach, expect, test } from 'bun:test';

import { findLaunchedThread } from '../../../services/factory/engine/factory-flow-runs-support.js';
import { createTestDb, seedProject, seedThread } from '../../helpers/test-db.js';

const scope = { userId: 'alice', projectId: 'p1' };
const since = '2026-12-22T10:00:00.000Z';
const TITLE = '[Factory review] #7 ';

let testDb: ReturnType<typeof createTestDb>;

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
  seedProject(testDb.db, { id: 'p1', userId: 'alice', path: '/tmp/p1' });
});

const thread = (id: string, readOnly: number, minute: number) =>
  seedThread(testDb.db, {
    ...scope,
    id,
    title: `${TITLE}abc`,
    source: 'factory',
    readOnly,
    createdAt: `2026-12-22T10:0${minute}:00.000Z`,
  });

test('a role adopts the newest read-only thread, whatever the others are titled', async () => {
  thread('implementing', 0, 9);
  expect(await findLaunchedThread(scope, TITLE, since, true)).toBeNull();
  thread('stopped', 1, 1);
  thread('reviewer', 1, 2);
  expect(await findLaunchedThread(scope, TITLE, since, true)).toBe('reviewer');
});
