/**
 * The `watchers` and `jobs` tRPC procedures (openspec
 * adopt-trpc-browser-api, task 5.4): read and write access, 404 / 403 before
 * validation, and null columns as absent fields. The REST routes are gone (task
 * 6.1); the tRPC procedures are the only server path to these rows.
 */
import { mockCoreGitRepoChecks } from '../helpers/module-mocks.js';

process.env.RUNNER_AUTH_SECRET = 'test-secret';

mockCoreGitRepoChecks();

import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';

import { sql } from 'drizzle-orm';

import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { seedProject, seedThread } from '../helpers/test-db.js';

const headersFor = (userId: string) => ({
  'X-Test-User-Id': userId,
  'Content-Type': 'application/json',
});

describe('watchers and jobs over tRPC', () => {
  let t: TestApp;
  const now = new Date().toISOString();

  const query = async (userId: string, path: string, input?: unknown) => {
    const qs = input === undefined ? '' : `?input=${encodeURIComponent(JSON.stringify(input))}`;
    const res = await t.app.request(`/api/trpc/${path}${qs}`, { headers: headersFor(userId) });
    return { status: res.status, body: await res.json() };
  };

  const mutate = async (userId: string, path: string, input: unknown) => {
    const res = await t.app.request(`/api/trpc/${path}`, {
      method: 'POST',
      headers: headersFor(userId),
      body: JSON.stringify(input),
    });
    return { status: res.status, body: await res.json() };
  };

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(() => {
    t.cleanup();
    t.db.run(sql`DELETE FROM watchers`);
    t.db.run(sql`DELETE FROM jobs`);
    seedProject(t.db, { id: 'p1', userId: 'owner', path: '/tmp/p1' });
    seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'owner' });
  });

  describe('watchers and jobs', () => {
    const watcher = (id: string, userId: string, status: string) => ({
      id,
      threadId: 't1',
      userId,
      key: id,
      label: id,
      nextWakeAt: 1,
      status,
      createdAt: now,
      updatedAt: now,
    });

    test('cancel stops a live watcher of the caller only; terminal ones stay', async () => {
      t.db
        .insert(t.schema.watchers)
        .values([watcher('w-live', 'owner', 'pending'), watcher('w-done', 'owner', 'done')])
        .run();

      expect((await mutate('intruder', 'watchers.cancel', { id: 'w-live' })).status).toBe(404);
      expect(
        (await mutate('owner', 'watchers.cancel', { id: 'w-live' })).body.result.data.status,
      ).toBe('cancelled');
      expect(
        (await mutate('owner', 'watchers.cancel', { id: 'w-done' })).body.result.data.status,
      ).toBe('done');
      expect((await query('intruder', 'watchers.list')).body.result.data).toEqual([]);
    });

    test('jobs.list returns only the caller’s jobs', async () => {
      t.db
        .insert(t.schema.jobs)
        .values({
          id: 'j1',
          threadId: 't1',
          userId: 'owner',
          command: 'sleep 1',
          logPath: '/tmp/j1.log',
          exitPath: '/tmp/j1.exit',
          startedAt: now,
          updatedAt: now,
        })
        .run();
      expect((await query('owner', 'jobs.list')).body.result.data.map((j: any) => j.id)).toEqual([
        'j1',
      ]);
      expect((await query('intruder', 'jobs.list')).body.result.data).toEqual([]);
    });
  });
});
