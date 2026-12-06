/**
 * A tab that comes back asks for the threads that changed while it was
 * hidden, in one request, instead of the thread list of every project.
 */
import { beforeAll, describe, expect, test } from 'bun:test';

import { installMemoryDatabase } from '../helpers/test-db.js';

let raw: import('bun:sqlite').Database;
let repos: typeof import('../../db/repos.js').repos;

beforeAll(async () => {
  raw = await installMemoryDatabase();
  const { autoMigrate } = await import('../../db/migrate.js');
  await autoMigrate();
  ({ repos } = await import('../../db/repos.js'));
});

// Scratch rows (no project): the filter does not depend on one.
function thread(id: string, userId: string, updatedAt: string, status = 'running') {
  raw.run(
    `INSERT INTO threads (id, user_id, title, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [id, userId, id, status, '2026-01-01T00:00:00.000Z', updatedAt],
  );
}

const ids = (rows: { id: string }[]) => rows.map((row) => row.id).sort();

describe('listThreads updatedSince', () => {
  test("returns the caller's threads changed since then, across projects", async () => {
    thread('t-old', 'u-changed', '2026-01-01T00:00:00.000Z');
    thread('t-new-a', 'u-changed', '2026-06-01T00:00:00.000Z');
    thread('t-new-b', 'u-changed', '2026-06-02T00:00:00.000Z');
    thread('t-other-user', 'u-someone-else', '2026-06-02T00:00:00.000Z');

    const { threads } = await repos.threads().listThreads({
      userId: 'u-changed',
      updatedSince: '2026-05-01T00:00:00.000Z',
    });

    expect(ids(threads)).toEqual(['t-new-a', 't-new-b']);
  });

  test('sees a thread the startup sweep interrupted', async () => {
    thread('t-stale', 'u-sweep', '2026-01-01T00:00:00.000Z');
    const before = new Date().toISOString();

    await repos.threads().markStaleThreadsInterrupted();

    const { threads } = await repos.threads().listThreads({
      userId: 'u-sweep',
      updatedSince: before,
    });
    expect(threads.map((row) => [row.id, row.status])).toEqual([['t-stale', 'interrupted']]);
  });
});
