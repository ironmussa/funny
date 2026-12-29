import { beforeEach, describe, expect, test } from 'bun:test';

import { Hono } from 'hono';
import { ok, okAsync } from 'neverthrow';

import type { ServerEnv } from '../../lib/types.js';
import type { ProxyTransport } from '../../middleware/proxy.js';
import { createJobRoutes } from '../../routes/jobs.js';
import { fakeRunnerAccess } from '../helpers/runner-access-fakes.js';
import { createTestDb, seedProject, seedRunner, seedThread } from '../helpers/test-db.js';

process.env.RUNNER_AUTH_SECRET ??= 'test-secret';

/** A job's log, cancel and release go to the runner of the job's thread. */
describe('job routes', () => {
  let targets: Array<{ query?: Record<string, string> }>;
  let wakes: string[];
  let reachable: boolean;
  let testDb: ReturnType<typeof createTestDb>;

  beforeEach(async () => {
    targets = [];
    wakes = [];
    reachable = true;
    testDb = createTestDb();
    const { setConnection } = await import('../../db/index.js');
    setConnection({
      db: testDb.db,
      schema: testDb.schema,
      sqlite: testDb.sqlite,
      mode: 'sqlite',
      close: async () => testDb.sqlite.close(),
    });
    seedProject(testDb.db, { id: 'px', userId: 'alice', path: '/x' });
    seedThread(testDb.db, { id: 't-box', projectId: 'px', userId: 'alice', runtime: 'sandbox' });
    const now = new Date().toISOString();
    testDb.db
      .insert(testDb.schema.jobs)
      .values({
        id: 'j1',
        threadId: 't-box',
        userId: 'alice',
        command: 'sleep 1',
        logPath: '/l',
        exitPath: '/e',
        startedAt: now,
        updatedAt: now,
      })
      .run();
  });

  function request(path: string, init: RequestInit = {}, userId = 'alice') {
    const transport: ProxyTransport = {
      runnerAccess: fakeRunnerAccess({
        runnerFor: () => (reachable ? 'r-box' : null),
        owners: { 'r-box': 'alice' },
        unavailableReason: 'thread-sandbox-unavailable',
        onSelect: (_userId, target) => targets.push(target as (typeof targets)[number]),
      }),
      requests: {
        isAvailable: async () => true,
        request: async () => ({ status: 200, headers: {}, body: '{}' }),
      },
      sandboxWaker: {
        leaveMessage: async () => ok(undefined),
        wake: (threadId) => {
          wakes.push(threadId);
          return okAsync('r-box');
        },
      },
    };
    const app = new Hono<ServerEnv>();
    app.use('*', async (c, next) => {
      c.set('userId', userId);
      await next();
    });
    app.route('/api/jobs', createJobRoutes(transport));
    return app.request(path, init);
  }

  test.each([
    ['/api/jobs/j1/log', 'GET'],
    ['/api/jobs/j1/cancel', 'POST'],
    ['/api/jobs/j1/release', 'POST'],
  ])('%s is resolved for the thread of the job', async (path, method) => {
    expect((await request(path, { method })).status).toBe(200);
    expect(targets.map((target) => target.query?.threadId)).toEqual(['t-box']);
  });

  test('the caller cannot name another thread', async () => {
    await request('/api/jobs/j1/cancel?threadId=t-mine', { method: 'POST' });
    expect(targets.map((target) => target.query?.threadId)).toEqual(['t-box']);
  });

  test("another user's job, or an unknown one, reaches no runner", async () => {
    expect((await request('/api/jobs/j1/log', {}, 'bob')).status).toBe(404);
    expect((await request('/api/jobs/nope/cancel', { method: 'POST' })).status).toBe(404);
    expect(targets).toEqual([]);
  });

  test('reading a log never wakes a stopped sandbox, cancelling does', async () => {
    reachable = false;
    expect((await request('/api/jobs/j1/log')).status).toBe(502);
    expect(wakes).toEqual([]);
    await request('/api/jobs/j1/cancel', { method: 'POST' });
    expect(wakes).toEqual(['t-box']);
  });

  describe('a job of a thread outside a sandbox', () => {
    const selected: string[] = [];
    const answer = async (row: { runnerId: string | null; threadRunnerId?: string }) => {
      selected.length = 0;
      for (const id of ['launcher', 'other'])
        seedRunner(testDb.db, { id, userId: 'alice', token: id });
      seedThread(testDb.db, {
        id: 't-host',
        projectId: 'px',
        userId: 'alice',
        runnerId: row.threadRunnerId ?? null,
      });
      const now = new Date().toISOString();
      testDb.db
        .insert(testDb.schema.jobs)
        .values({
          id: 'j2',
          threadId: 't-host',
          userId: 'alice',
          runnerId: row.runnerId,
          command: 'sleep 1',
          logPath: '/l',
          exitPath: '/e',
          startedAt: now,
          updatedAt: now,
        })
        .run();
      const app = new Hono<ServerEnv>();
      app.use('*', async (c, next) => {
        c.set('userId', 'alice');
        await next();
      });
      app.route(
        '/api/jobs',
        createJobRoutes({
          runnerAccess: fakeRunnerAccess({
            runnerFor: () => 'other',
            owners: { launcher: 'alice', gone: 'alice', other: 'alice' },
            allowProject: (runnerId) => runnerId !== 'gone',
          }),
          requests: {
            isAvailable: async () => true,
            request: async (runnerId) => {
              selected.push(runnerId);
              return { status: 200, headers: {}, body: '{}' };
            },
          },
        }),
      );
      return (await app.request('/api/jobs/j2/cancel', { method: 'POST' })).status;
    };

    test('goes to the runner that launched it, not to the one serving the thread now', async () => {
      expect(await answer({ runnerId: 'launcher', threadRunnerId: 'other' })).toBe(200);
      expect(selected).toEqual(['launcher']);
    });

    test("from before runners were recorded, goes to its thread's runner", async () => {
      expect(await answer({ runnerId: null, threadRunnerId: 'launcher' })).toBe(200);
      expect(selected).toEqual(['launcher']);
    });

    test('reaches no runner once its own lost the project', async () => {
      expect(await answer({ runnerId: 'gone', threadRunnerId: 'other' })).toBe(502);
      expect(selected).toEqual([]);
    });
  });
});
