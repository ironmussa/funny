/**
 * A tab that comes back reads the last changed threads of every project in
 * one request, instead of the thread list of each project.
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

describe("listThreads sort: 'updated'", () => {
  test("returns the caller's last changed threads first, across projects", async () => {
    thread('t-old', 'u-changed', '2026-01-01T00:00:00.000Z');
    thread('t-new-a', 'u-changed', '2026-06-01T00:00:00.000Z');
    thread('t-new-b', 'u-changed', '2026-06-02T00:00:00.000Z');
    thread('t-other-user', 'u-someone-else', '2026-07-01T00:00:00.000Z');

    const { threads } = await repos.threads().listThreads({
      userId: 'u-changed',
      sort: 'updated',
      limit: 2,
    });

    expect(threads.map((row) => row.id)).toEqual(['t-new-b', 't-new-a']);
  });

  test('puts a thread the startup sweep interrupted first', async () => {
    thread('t-quiet', 'u-sweep', '2026-06-01T00:00:00.000Z', 'completed');
    thread('t-stale', 'u-sweep', '2026-01-01T00:00:00.000Z');

    await repos.threads().markStaleThreadsInterrupted();

    const { threads } = await repos.threads().listThreads({ userId: 'u-sweep', sort: 'updated' });
    expect(threads.map((row) => [row.id, row.status])).toEqual([
      ['t-stale', 'interrupted'],
      ['t-quiet', 'completed'],
    ]);
  });
});

describe('listThreads columns', () => {
  test("reads a list row without the agent's init info", async () => {
    thread('t-init', 'u-init', '2026-06-01T00:00:00.000Z');
    raw.run(`UPDATE threads SET init_tools = ?, init_slash_commands = ? WHERE id = ?`, [
      JSON.stringify(['Read', 'Write']),
      JSON.stringify(['/review']),
      't-init',
    ]);

    const { threads } = await repos.threads().listThreads({ userId: 'u-init' });

    expect(threads.map((row) => row.id)).toEqual(['t-init']);
    expect(threads[0]).not.toHaveProperty('initTools');
    expect(threads[0]).not.toHaveProperty('initSlashCommands');
    expect(threads[0]).toHaveProperty('title', 't-init');
  });
});
