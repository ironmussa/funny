/**
 * A command and a wake belong to the runner that launched or armed them. With
 * two runners, the second one once took the first one's command for a
 * killed process and woke the agent on a machine without its folder.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { handleDataMessageWithAck } from '../../services/data-handler.js';
import { resetDataScopeCache } from '../../services/data-scope.js';
import { sweepOrphanedWork } from '../../services/orphaned-work.js';
import type { BrowserEvent, BrowserEventSink } from '../../services/runner-ports.js';
import {
  resetRunnerScopeCache,
  setDefaultRunner,
  setProjectRunner,
} from '../../services/runner-scope.js';
import { createTestDb, seedProject, seedRunner, seedThread } from '../helpers/test-db.js';

const FORBIDDEN = { type: 'data:ack', success: false, error: 'Forbidden' };

let testDb: ReturnType<typeof createTestDb>;
let events: BrowserEvent[];

const browser: Pick<BrowserEventSink, 'toUser'> = {
  toUser: (_userId, event) => void events.push(event),
};

const send = (runnerId: string, type: string, payload: Record<string, unknown>) =>
  handleDataMessageWithAck(runnerId, 'alice', { type, payload });

const now = new Date().toISOString();
const launch = (runnerId: string, row: { id?: string; runnerId?: string } = {}) =>
  send(runnerId, 'data:job_insert', {
    threadId: 't1',
    row: {
      id: 'j1',
      threadId: 't1',
      command: 'sleep 1',
      pid: 4242,
      logPath: '/l',
      exitPath: '/e',
      status: 'running',
      startedAt: now,
      updatedAt: now,
      ...row,
    },
  });
const arm = (runnerId: string) =>
  send(runnerId, 'data:watcher_insert', {
    threadId: 't1',
    row: {
      id: 'w1',
      threadId: 't1',
      key: 'k',
      label: 'l',
      nextWakeAt: 1,
      lastDelayMs: 1,
      wakeCount: 0,
      maxWakes: 5,
      deadline: null,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    },
  });

const runningJobs = async (runnerId: string) =>
  (await send(runnerId, 'data:job_list_running', {})).jobs.map((j: { id: string }) => j.id);
const dueWatchers = async (runnerId: string) =>
  (await send(runnerId, 'data:watcher_list_due', { now: Date.now() })).watchers.map(
    (w: { id: string }) => w.id,
  );
const job = () => testDb.db.select().from(testDb.schema.jobs).get();
const watcher = () => testDb.db.select().from(testDb.schema.watchers).get();
const thread = () => testDb.db.select().from(testDb.schema.threads).get();

beforeEach(async () => {
  events = [];
  resetRunnerScopeCache();
  resetDataScopeCache();
  testDb = createTestDb();
  const { setConnection } = await import('../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  seedProject(testDb.db, { id: 'p1', userId: 'alice' });
  for (const id of ['home', 'dev']) {
    seedRunner(testDb.db, { id, userId: 'alice', token: `t-${id}`, hostname: id });
  }
  seedThread(testDb.db, {
    id: 't1',
    projectId: 'p1',
    userId: 'alice',
    runnerId: 'home',
    status: 'running',
  });
  await setDefaultRunner('alice', 'home');
});

describe('two runners', () => {
  test('a command is listed, read and ended only by the runner that launched it', async () => {
    await launch('home', { runnerId: 'dev' });
    expect(job()?.runnerId).toBe('home');

    expect(await runningJobs('dev')).toEqual([]);
    expect(await send('dev', 'data:job_get', { id: 'j1' })).toEqual(FORBIDDEN);
    const kill = { id: 'j1', patch: { status: 'killed' } };
    expect(await send('dev', 'data:job_update', kill)).toEqual(FORBIDDEN);
    expect(job()?.status).toBe('running');

    expect(await runningJobs('home')).toEqual(['j1']);
    expect(await send('home', 'data:job_update', kill)).toMatchObject({ applied: true });
  });

  test("the thread's first runner does not decide: the command may run on another", async () => {
    await setProjectRunner('p1', 'alice', 'dev');
    await launch('dev');
    expect(await runningJobs('dev')).toEqual(['j1']);
    expect(await runningJobs('home')).toEqual([]);
  });

  test('a wake fires only on the runner that armed it', async () => {
    await arm('home');
    expect(await dueWatchers('dev')).toEqual([]);
    const fire = { id: 'w1', patch: { status: 'fired' } };
    expect(await send('dev', 'data:watcher_update', fire)).toEqual(FORBIDDEN);
    expect(await dueWatchers('home')).toEqual(['w1']);
  });

  test('a wake the agent arms again on another runner moves there', async () => {
    await arm('home');
    await setProjectRunner('p1', 'alice', 'dev');
    const live = await send('dev', 'data:watcher_get_live_by_thread_key', {
      threadId: 't1',
      key: 'k',
    });
    expect(live.watcher.id).toBe('w1');
    await send('dev', 'data:watcher_update', {
      id: 'w1',
      patch: { status: 'pending', nextWakeAt: 2 },
    });
    expect(watcher()?.runnerId).toBe('dev');
    expect(await dueWatchers('dev')).toEqual(['w1']);
    expect(await dueWatchers('home')).toEqual([]);
  });

  test("rows from before runners were recorded belong to the thread's runner", async () => {
    await launch('home');
    await arm('home');
    testDb.sqlite.run('UPDATE jobs SET runner_id = NULL');
    testDb.sqlite.run('UPDATE watchers SET runner_id = NULL');
    expect([await runningJobs('dev'), await dueWatchers('dev')]).toEqual([[], []]);
    expect([await runningJobs('home'), await dueWatchers('home')]).toEqual([['j1'], ['w1']]);

    // No runner is known at all: nobody guesses.
    testDb.sqlite.run('UPDATE threads SET runner_id = NULL');
    expect([await runningJobs('home'), await dueWatchers('home')]).toEqual([[], []]);
  });
});

describe('work left on a runner that lost the project', () => {
  test('ends as orphaned, no runner inherits it, and the thread is let go', async () => {
    await launch('home');
    await arm('home');
    await setProjectRunner('p1', 'alice', 'dev');
    expect(await runningJobs('dev')).toEqual([]);

    await sweepOrphanedWork(browser);
    expect(job()?.status).toBe('orphaned');
    expect(watcher()?.status).toBe('cancelled');
    expect(thread()?.status).toBe('interrupted');
    expect(events.map((event) => event.type)).toEqual([
      'job:updated',
      'agent:status',
      'watcher:cancelled',
    ]);
  });

  test('also when the default runner of a scratch thread changes, or the runner is removed', async () => {
    testDb.sqlite.run('UPDATE threads SET project_id = NULL, is_scratch = 1');
    await launch('home');
    await sweepOrphanedWork(browser);
    expect(job()?.status).toBe('running');

    await setDefaultRunner('alice', 'dev');
    await sweepOrphanedWork(browser);
    expect(job()?.status).toBe('orphaned');

    await launch('dev', { id: 'j2' });
    testDb.sqlite.run("DELETE FROM runners WHERE id = 'dev'");
    resetRunnerScopeCache();
    await sweepOrphanedWork(browser);
    expect(
      testDb.db
        .select()
        .from(testDb.schema.jobs)
        .all()
        .map((j) => j.status),
    ).toEqual(['orphaned', 'orphaned']);
  });

  test('a runner that is only offline keeps its work', async () => {
    await launch('home');
    await arm('home');
    testDb.sqlite.run("UPDATE runners SET status = 'offline' WHERE id = 'home'");
    await sweepOrphanedWork(browser);
    expect([job()?.status, watcher()?.status, thread()?.status]).toEqual([
      'running',
      'pending',
      'running',
    ]);
  });

  test('a thread whose agent works on another runner stays running', async () => {
    await launch('home');
    testDb.sqlite.run(`UPDATE runners SET active_thread_ids = '["t1"]' WHERE id = 'dev'`);
    await setProjectRunner('p1', 'alice', 'dev');
    await sweepOrphanedWork(browser);
    expect([job()?.status, thread()?.status]).toEqual(['orphaned', 'running']);
  });
});
