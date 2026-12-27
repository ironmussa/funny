/**
 * A runner that restarts marks its `running` threads `interrupted` and resumes
 * them. A thread one of its commands holds is not one of them: the command
 * survives the runner, and its end wakes the agent (openspec
 * `thread-running-while-command-holds`).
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

const AT = '2026-01-01T00:00:00.000Z';

function thread(id: string, runnerId: string, status = 'running') {
  raw.run(
    `INSERT OR IGNORE INTO runners (id, name, hostname, token, registered_at, last_heartbeat_at)
     VALUES (?, ?, 'host', ?, ?, ?)`,
    [runnerId, runnerId, `token-${runnerId}`, AT, AT],
  );
  raw.run(
    `INSERT INTO threads (id, user_id, title, status, runner_id, created_at, updated_at)
     VALUES (?, 'u-1', ?, ?, ?, ?, ?)`,
    [id, id, status, runnerId, AT, AT],
  );
}

function job(id: string, threadId: string, status: string, kind = 'command') {
  raw.run(
    `INSERT INTO jobs (id, thread_id, user_id, command, log_path, exit_path, kind, status, started_at, updated_at)
     VALUES (?, ?, 'u-1', 'sleep 60', '/tmp/log', '/tmp/exit', ?, ?, ?, ?)`,
    [id, threadId, kind, status, AT, AT],
  );
}

const statusOf = (id: string) =>
  raw.query<{ status: string }, [string]>('SELECT status FROM threads WHERE id = ?').get(id)
    ?.status;

describe('markAndListStaleThreads', () => {
  test('keeps a thread a running command holds, and interrupts the others', async () => {
    thread('t-held', 'r-1');
    job('j-held', 't-held', 'running');
    thread('t-service', 'r-1');
    job('j-service', 't-service', 'running', 'service');
    // The agent CLI's own background task died with the agent's process.
    thread('t-agent-task', 'r-1');
    job('j-agent-task', 't-agent-task', 'running', 'agent_task');
    thread('t-ended-job', 'r-1');
    job('j-ended', 't-ended-job', 'exited');
    thread('t-no-job', 'r-1');
    thread('t-other-runner', 'r-2');

    const stale = await repos.threads().markAndListStaleThreads('r-1');

    expect(stale.map((row) => row.id).sort()).toEqual([
      't-agent-task',
      't-ended-job',
      't-no-job',
      't-service',
    ]);
    expect(statusOf('t-held')).toBe('running');
    expect(statusOf('t-service')).toBe('interrupted');
    expect(statusOf('t-agent-task')).toBe('interrupted');
    expect(statusOf('t-ended-job')).toBe('interrupted');
    expect(statusOf('t-no-job')).toBe('interrupted');
    expect(statusOf('t-other-runner')).toBe('running');
  });

  test('interrupts the thread at the next restart once its command ended', async () => {
    thread('t-later', 'r-3');
    job('j-later', 't-later', 'running');
    expect(await repos.threads().markAndListStaleThreads('r-3')).toEqual([]);

    raw.run(`UPDATE jobs SET status = 'cancelled' WHERE id = 'j-later'`);

    const stale = await repos.threads().markAndListStaleThreads('r-3');
    expect(stale.map((row) => row.id)).toEqual(['t-later']);
    expect(statusOf('t-later')).toBe('interrupted');
  });

  test('listOnly answers the stale threads and marks none, however often it is asked', async () => {
    thread('t-list-1', 'r-4');
    thread('t-list-2', 'r-4');
    for (let asked = 0; asked < 2; asked++) {
      const stale = await repos.threads().markAndListStaleThreads('r-4', { listOnly: true });
      expect(stale.map((row) => row.id).sort()).toEqual(['t-list-1', 't-list-2']);
    }
    expect(statusOf('t-list-1')).toBe('running');
    expect(statusOf('t-list-2')).toBe('running');
  });

  test("threadIds marks only those, and only among the runner's own stale threads", async () => {
    thread('t-named', 'r-5');
    thread('t-working', 'r-5');
    thread('t-done', 'r-5', 'completed');
    thread('t-foreign', 'r-6');

    const stale = await repos
      .threads()
      .markAndListStaleThreads('r-5', { threadIds: ['t-named', 't-done', 't-foreign'] });

    expect(stale.map((row) => row.id)).toEqual(['t-named']);
    expect(statusOf('t-named')).toBe('interrupted');
    expect(statusOf('t-working')).toBe('running');
    expect(statusOf('t-done')).toBe('completed');
    expect(statusOf('t-foreign')).toBe('running');
  });
});
