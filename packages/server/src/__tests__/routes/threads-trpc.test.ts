/**
 * The `threads` tRPC procedures (openspec adopt-trpc-browser-api, task 4.2):
 * the server-answered reads and field updates, their authorization (owner,
 * sharee, stranger), 404-before-400, realtime events, and the REST paths they
 * replaced, which answer 404.
 */
import { mockCoreGitRepoChecks } from '../helpers/module-mocks.js';

process.env.RUNNER_AUTH_SECRET = 'test-secret';

mockCoreGitRepoChecks();

import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';

import { sql } from 'drizzle-orm';

import { FakeBrowserEventSink } from '../helpers/runner-port-fakes.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { seedMessage, seedProject, seedThread } from '../helpers/test-db.js';

const headersFor = (userId: string) => ({
  'X-Test-User-Id': userId,
  'Content-Type': 'application/json',
});

describe('threads tRPC procedures', () => {
  let t: TestApp;
  const browserEvents = new FakeBrowserEventSink();

  const query = async (userId: string, path: string, input?: unknown) => {
    const qs = input === undefined ? '' : `?input=${encodeURIComponent(JSON.stringify(input))}`;
    const res = await t.app.request(`/api/trpc/threads.${path}${qs}`, {
      headers: headersFor(userId),
    });
    return { status: res.status, body: await res.json() };
  };

  const mutate = async (userId: string, path: string, input: unknown) => {
    const res = await t.app.request(`/api/trpc/threads.${path}`, {
      method: 'POST',
      headers: headersFor(userId),
      body: JSON.stringify(input),
    });
    return { status: res.status, body: await res.json() };
  };

  const shareWithUser2 = async (level: 'view' | 'steer') => {
    const { repos } = await import('../../db/repos.js');
    await repos.threadShares().createShare({
      threadId: 't1',
      sharedWithUserId: 'user-2',
      sharedByUserId: 'user-1',
      level,
    });
  };

  beforeAll(async () => {
    t = await createTestApp({ browserEvents });
  });

  beforeEach(() => {
    t.cleanup();
    browserEvents.deliveries.length = 0;
    browserEvents.publications.length = 0;
    t.db.run(sql`DELETE FROM thread_shares`);
    t.db.run(sql`DELETE FROM resource_grants`);
    seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/tmp/p1' });
    seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1', title: 'First' });
    seedMessage(t.db, { id: 'm1', threadId: 't1', role: 'user', content: 'hello world' });
  });

  describe('reads', () => {
    test('list without input reads the defaults and returns only the caller’s threads', async () => {
      seedThread(t.db, { id: 't2', projectId: 'p1', userId: 'user-2' });
      const res = await query('user-1', 'list');
      expect(res.status).toBe(200);
      expect(res.body.result.data.threads.map((th: any) => th.id)).toEqual(['t1']);
      expect(res.body.result.data.hasMore).toBe(false);
    });

    test('get returns the detail with messages; a stranger gets 404', async () => {
      const own = await query('user-1', 'get', { id: 't1' });
      expect(own.status).toBe(200);
      expect(own.body.result.data.messages.map((m: any) => m.id)).toEqual(['m1']);
      expect(own.body.result.data.viewerShareLevel).toBeNull();

      const stranger = await query('user-2', 'get', { id: 't1' });
      expect(stranger.status).toBe(404);
      expect(stranger.body.error.message).toBe('Thread not found');
    });

    test('get returns a stored tool policy by its id, and none for a thread without one', async () => {
      seedThread(t.db, {
        id: 't-orch',
        projectId: 'p1',
        userId: 'user-1',
        toolPolicy: JSON.stringify({ id: 'orchestrator', allowedTools: [], disallowedTools: [] }),
      });
      seedThread(t.db, { id: 't-legacy', projectId: 'p1', userId: 'user-1' });
      const rows = t.db.all<{ id: string; tool_policy: string | null }>(
        sql`SELECT id, tool_policy FROM threads WHERE id = 't-legacy'`,
      );
      expect(rows[0]?.tool_policy).toBeNull();

      const orchestrator = await query('user-1', 'get', { id: 't-orch' });
      expect(orchestrator.body.result.data.toolPolicy).toBe('orchestrator');
      const legacy = await query('user-1', 'get', { id: 't-legacy' });
      expect(legacy.body.result.data.toolPolicy).toBeUndefined();
    });

    test('get and list say which threads are read-only', async () => {
      seedThread(t.db, { id: 't-ro', projectId: 'p1', userId: 'user-1' });
      t.db.run(sql`UPDATE threads SET read_only = 1 WHERE id = 't-ro'`);

      expect((await query('user-1', 'get', { id: 't-ro' })).body.result.data.readOnly).toBe(true);
      expect((await query('user-1', 'get', { id: 't1' })).body.result.data.readOnly).toBe(false);
      const list = await query('user-1', 'list');
      const row = list.body.result.data.threads.find((th: any) => th.id === 't-ro');
      expect(row.readOnly).toBe(true);
    });

    test('a view sharee can read the thread and its messages, with its share level', async () => {
      await shareWithUser2('view');
      const detail = await query('user-2', 'get', { id: 't1' });
      expect(detail.status).toBe(200);
      expect(detail.body.result.data.viewerShareLevel).toBe('view');

      const messages = await query('user-2', 'messages', { id: 't1', limit: 10 });
      expect(messages.status).toBe(200);
      const search = await query('user-2', 'searchMessages', { id: 't1', q: 'hello' });
      expect(search.body.result.data.results).toHaveLength(1);
    });

    test('messages of another user’s thread answer 404', async () => {
      expect((await query('user-2', 'messages', { id: 't1' })).status).toBe(404);
      expect((await query('user-2', 'searchMessages', { id: 't1', q: 'x' })).status).toBe(404);
    });
  });

  describe('writes', () => {
    test('update renames, records the stage move and broadcasts it', async () => {
      const res = await mutate('user-1', 'update', {
        id: 't1',
        data: { title: 'Renamed', stage: 'review' },
      });
      expect(res.status).toBe(200);
      expect(res.body.result.data).toMatchObject({ id: 't1', title: 'Renamed', stage: 'review' });
      expect(browserEvents.deliveries.at(-1)).toMatchObject({
        target: 'user',
        id: 'user-1',
        event: { type: 'thread:stage-changed', data: { fromStage: 'backlog', toStage: 'review' } },
      });
    });

    test('settleIntegrated moves the thread to done once, never back after the user moved it', async () => {
      t.db.run(sql`DELETE FROM stage_history`);
      const first = await mutate('user-1', 'settleIntegrated', { id: 't1' });
      expect(first.body.result.data).toMatchObject({ moved: true, thread: { stage: 'done' } });

      await mutate('user-1', 'update', { id: 't1', data: { stage: 'review' } });
      const again = await mutate('user-1', 'settleIntegrated', { id: 't1' });
      expect(again.body.result.data).toMatchObject({ moved: false, thread: { stage: 'review' } });
      expect((await mutate('user-2', 'settleIntegrated', { id: 't1' })).status).toBe(404);
    });

    test('setPermissionMode persists and broadcasts thread:updated', async () => {
      const res = await mutate('user-1', 'setPermissionMode', { id: 't1', permissionMode: 'plan' });
      expect(res.body.result.data.permissionMode).toBe('plan');
      expect(browserEvents.deliveries.at(-1)).toMatchObject({
        target: 'user',
        event: { type: 'thread:updated', data: { permissionMode: 'plan' } },
      });
    });

    test('a sharee, even at steer level, cannot write (404)', async () => {
      await shareWithUser2('steer');
      expect((await mutate('user-2', 'update', { id: 't1', data: { title: 'x' } })).status).toBe(
        404,
      );
      expect(
        (await mutate('user-2', 'setPermissionMode', { id: 't1', permissionMode: 'plan' })).status,
      ).toBe(404);
      expect((await mutate('user-2', 'setStage', { id: 't1', value: 'done' })).status).toBe(404);
    });

    test('404 wins over invalid input; the owner with invalid input gets 400', async () => {
      const stranger = await mutate('user-2', 'setStatus', { id: 't1', value: 'bogus' });
      expect(stranger.status).toBe(404);

      const owner = await mutate('user-1', 'setStatus', { id: 't1', value: 'bogus' });
      expect(owner.status).toBe(400);
      expect(owner.body.error.message).toContain('Invalid status "bogus"');
    });

    test('worktreePath is not writable (Security CR-4)', async () => {
      await mutate('user-1', 'update', { id: 't1', data: { worktreePath: '/etc' } });
      const detail = await query('user-1', 'get', { id: 't1' });
      expect(detail.body.result.data.worktreePath).not.toBe('/etc');
    });
  });

  describe('retired REST paths', () => {
    // These were REST routes before the procedures. They must answer 404 on the
    // server: left unrouted they would reach the runner proxy catch-all.
    test.each([
      ['GET', '/api/threads?projectId=p1'],
      ['GET', '/api/threads/scratch'],
      ['GET', '/api/threads/archived'],
      ['GET', '/api/threads/search/content?q=hello'],
      ['GET', '/api/threads/t1'],
      ['GET', '/api/threads/t1/messages?limit=10'],
      ['GET', '/api/threads/t1/messages/search?q=hello'],
      ['PATCH', '/api/threads/t1'],
      ['PATCH', '/api/threads/t1/permission-mode'],
      ['PATCH', '/api/threads/t1/status'],
      ['PATCH', '/api/threads/t1/stage'],
    ])('%s %s answers 404', async (method, path) => {
      const res = await t.app.request(path, {
        method,
        headers: headersFor('user-1'),
        body: method === 'PATCH' ? JSON.stringify({ pinned: true, value: 'running' }) : undefined,
      });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'Not found' });
    });

    test('a retired write changes nothing', async () => {
      await t.app.request('/api/threads/t1', {
        method: 'PATCH',
        headers: headersFor('user-1'),
        body: JSON.stringify({ pinned: true }),
      });
      const detail = await query('user-1', 'get', { id: 't1' });
      expect(detail.body.result.data.pinned).toBe(false);
    });
  });
});
