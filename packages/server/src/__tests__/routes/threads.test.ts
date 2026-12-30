/**
 * Integration tests for the server-owned thread operations: the `threads`
 * tRPC procedures (lists, detail, messages, search, field updates) and the
 * REST routes that remain (delete, comments, queue, events). Does NOT test
 * runner-proxied operations (POST /, POST /idle, POST /:id/message, etc.).
 */

// Set env vars before any module imports
process.env.RUNNER_AUTH_SECRET = 'test-secret';

const relayCalls: Array<{ userId: string; event: BrowserEvent }> = [];
const threadViewerCalls: Array<{ threadId: string; event: BrowserEvent }> = [];

import { describe, test, expect, beforeAll, beforeEach } from 'bun:test';

import { eq } from 'drizzle-orm';
import { z } from 'zod';

import type { BrowserEvent, BrowserEventSink } from '../../services/runner-ports.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import {
  seedProject,
  seedThread,
  seedMessage,
  seedMessageQueue,
  seedThreadEvent,
  seedTeamProject,
  seedToolCall,
} from '../helpers/test-db.js';
import { threadProcedures } from '../helpers/thread-procedures.js';

const browserEvents: BrowserEventSink = {
  publish: () => {},
  toUser: (userId, event) => relayCalls.push({ userId, event }),
  toAll: () => {},
  toThreadStream: () => {},
  toThreadPresence: () => {},
  toThreadViewers: (threadId, event) => threadViewerCalls.push({ threadId, event }),
  evictFromThread: () => {},
};

describe('Thread Routes (Integration)', () => {
  let t: TestApp;

  /** The `threads` tRPC procedures: lists, detail, messages and field updates have no REST route. */
  const threads = (userId: string, extras?: { orgId?: string }) =>
    threadProcedures(t, userId, extras);

  beforeAll(async () => {
    t = await createTestApp({ browserEvents });
  });

  beforeEach(() => {
    t.cleanup();
    relayCalls.length = 0;
    threadViewerCalls.length = 0;
  });

  // ── threads.list ──────────────────────────────

  describe('threads.list', () => {
    test('returns threads filtered by projectId', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedProject(t.db, { id: 'p2', userId: 'user-1', path: '/b' });
      seedThread(t.db, {
        id: 't1',
        projectId: 'p1',
        title: 'Thread 1',
        userId: 'user-1',
      });
      seedThread(t.db, {
        id: 't2',
        projectId: 'p2',
        title: 'Thread 2',
        userId: 'user-1',
      });

      const res = await threads('user-1').query('list', { projectId: 'p1' });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.threads).toHaveLength(1);
      expect(body.threads[0].title).toBe('Thread 1');
    });

    test('scopes threads to the requesting user', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1', title: 'Mine' });
      seedThread(t.db, { id: 't2', projectId: 'p1', userId: 'user-2', title: 'Theirs' });

      const res = await threads('user-1').query('list', { projectId: 'p1' });
      const body = await res.json();
      expect(body.threads).toHaveLength(1);
      expect(body.threads[0].title).toBe('Mine');
    });

    test("org mode lists only the caller's own and explicitly shared threads", async () => {
      // Regression: in org mode the list was scoped by org project only, so
      // every member saw every other member's threads (+ last message snippet).
      seedProject(t.db, { id: 'p1', userId: 'user-2', path: '/a' });
      seedTeamProject(t.db, { teamId: 'org-1', projectId: 'p1' });
      seedThread(t.db, { id: 't-mine', projectId: 'p1', userId: 'user-1' });
      seedThread(t.db, { id: 't-private', projectId: 'p1', userId: 'user-2' });
      seedThread(t.db, { id: 't-shared', projectId: 'p1', userId: 'user-2' });
      seedMessage(t.db, {
        id: 'm-private',
        threadId: 't-private',
        role: 'assistant',
        content: 'secret',
      });
      t.db
        .insert(t.schema.threadShares)
        .values({
          threadId: 't-shared',
          sharedWithUserId: 'user-1',
          sharedByUserId: 'user-2',
          level: 'view',
          createdAt: new Date().toISOString(),
        })
        .run();

      const res = await threads('user-1', { orgId: 'org-1' }).query('list');
      expect(res.status).toBe(200);
      const body = await res.json();
      const ids = body.threads.map((th: { id: string }) => th.id).sort();
      expect(ids).toEqual(['t-mine', 't-shared']);
      expect(body.total).toBe(2);
    });
  });

  describe('threads.list by stage', () => {
    test('pages one kanban column over several projects', async () => {
      for (const id of ['p1', 'p2', 'p3']) {
        seedProject(t.db, { id, userId: 'user-1', path: `/${id}` });
        seedThread(t.db, { id: `${id}-review`, projectId: id, userId: 'user-1', stage: 'review' });
        seedThread(t.db, { id: `${id}-done`, projectId: id, userId: 'user-1', stage: 'done' });
      }
      seedThread(t.db, {
        id: 'gone',
        projectId: 'p1',
        userId: 'user-1',
        stage: 'review',
        archived: 1,
      });
      seedThread(t.db, { id: 'theirs', projectId: 'p1', userId: 'user-2', stage: 'review' });

      const list = async (query: Record<string, unknown>) => {
        const res = await threads('user-1').query('list', { projectIds: ['p1', 'p2'], ...query });
        expect(res.status).toBe(200);
        const body = await res.json();
        return { ...body, ids: body.threads.map((th: { id: string }) => th.id).sort() };
      };

      const review = await list({ stage: 'review' });
      expect(review.ids).toEqual(['p1-review', 'p2-review']);
      expect(review.total).toBe(2);
      expect(await list({ stage: 'review', limit: 1 })).toMatchObject({ total: 2, hasMore: true });
      expect((await list({ stage: 'archived' })).ids).toEqual(['gone']);
    });
  });

  // ── threads.projectLists ──────────────────────────────

  describe('threads.projectLists', () => {
    test("answers each project's first page in one call, with its own limit", async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedProject(t.db, { id: 'p2', userId: 'user-1', path: '/b' });
      for (const n of [1, 2, 3]) {
        seedThread(t.db, { id: `a${n}`, projectId: 'p1', userId: 'user-1' });
      }
      seedThread(t.db, { id: 'b1', projectId: 'p2', userId: 'user-1' });

      const res = await threads('user-1').query('projectLists', {
        lists: [
          { projectId: 'p1', limit: 2 },
          { projectId: 'p2', limit: 50 },
        ],
      });
      expect(res.status).toBe(200);
      const { lists } = await res.json();
      expect(lists.map((l: { projectId: string }) => l.projectId)).toEqual(['p1', 'p2']);
      expect(lists[0].threads).toHaveLength(2);
      expect(lists[0]).toMatchObject({ total: 3, hasMore: true });
      expect(lists[1].threads.map((th: { id: string }) => th.id)).toEqual(['b1']);
      expect(lists[1].hasMore).toBe(false);
    });

    test('applies the same visibility as threads.list to every project', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedProject(t.db, { id: 'p-other', userId: 'user-2', path: '/c' });
      seedThread(t.db, { id: 'mine', projectId: 'p1', userId: 'user-1' });
      seedThread(t.db, { id: 'theirs', projectId: 'p1', userId: 'user-2' });
      seedThread(t.db, { id: 'foreign', projectId: 'p-other', userId: 'user-2' });

      const res = await threads('user-1').query('projectLists', {
        lists: [
          { projectId: 'p1', limit: 50 },
          { projectId: 'p-other', limit: 50 },
        ],
      });
      const { lists } = await res.json();
      expect(lists[0].threads.map((th: { id: string }) => th.id)).toEqual(['mine']);
      expect(lists[1]).toMatchObject({ threads: [], total: 0 });
    });

    test('refuses an empty request', async () => {
      const res = await threads('user-1').query('projectLists', { lists: [] });
      expect(res.status).toBe(400);
    });
  });

  // ── threads.get ──────────────────────────────

  describe('threads.get', () => {
    test('returns thread with messages', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, {
        id: 't1',
        projectId: 'p1',
        title: 'Test Thread',
        userId: 'user-1',
      });
      seedMessage(t.db, {
        id: 'msg1',
        threadId: 't1',
        role: 'user',
        content: 'Hello',
      });

      const res = await threads('user-1').query('get', { id: 't1' });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.title).toBe('Test Thread');
      expect(body.messages).toHaveLength(1);
      expect(body.messages[0].content).toBe('Hello');
    });

    test('returns 404 for non-existent thread', async () => {
      const res = await threads('user-1').query('get', { id: 'nonexistent' });
      expect(res.status).toBe(404);
    });
  });

  // ── threads.update ──────────────────────────────

  describe('threads.update', () => {
    test('updates thread title', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, {
        id: 't1',
        projectId: 'p1',
        title: 'Old Title',
        userId: 'user-1',
      });

      const res = await threads('user-1').mutate('update', {
        id: 't1',
        data: {
          title: 'New Title',
        },
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.title).toBe('New Title');
    });

    test('archives a thread (boolean to integer conversion)', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });

      const res = await threads('user-1').mutate('update', {
        id: 't1',
        data: {
          archived: true,
        },
      });
      expect(res.status).toBe(200);
      // The column stays an integer; the response is the contract's boolean.
      expect((await res.json()).archived).toBe(true);
      const [row] = await t.db.select().from(t.schema.threads).where(eq(t.schema.threads.id, 't1'));
      expect(row.archived).toBe(1);
    });

    test('pins a thread', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });

      const res = await threads('user-1').mutate('update', {
        id: 't1',
        data: {
          pinned: true,
        },
      });
      expect(res.status).toBe(200);
      expect((await res.json()).pinned).toBe(true);
    });

    test('updates stage', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });

      const res = await threads('user-1').mutate('update', {
        id: 't1',
        data: {
          stage: 'in_progress',
        },
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.stage).toBe('in_progress');
    });

    test('returns 404 for non-existent thread', async () => {
      const res = await threads('user-1').mutate('update', {
        id: 'nonexistent',
        data: {
          title: 'X',
        },
      });
      expect(res.status).toBe(404);
    });

    test('ignores non-allowed fields', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, {
        id: 't1',
        projectId: 'p1',
        userId: 'user-1',
        title: 'Original',
      });

      const res = await threads('user-1').mutate('update', {
        id: 't1',
        data: {
          id: 'hacked-id',
          projectId: 'hacked-project',
          userId: 'hacked-user',
        },
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      // None of the forbidden fields should be changed
      expect(body.id).toBe('t1');
      expect(body.projectId).toBe('p1');
      expect(body.userId).toBe('user-1');
    });

    /*
     * Security CR-4 — `worktreePath` is intentionally NOT in the PATCH
     * allow-list. It's set exclusively by the runtime's `createWorktree`
     * flow and identifies a directory the runner trusts as cwd. Letting
     * clients overwrite it lets them pivot the runner to /etc, another
     * user's HOME, etc., bypassing path-scope checks.
     */
    test('PATCH refuses to set worktreePath even when supplied (CR-4)', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });

      // Attacker tries to PATCH the cwd to /etc — the field is not in the
      // allow-list so the update must NOT apply.
      const res = await threads('user-1').mutate('update', {
        id: 't1',
        data: {
          worktreePath: '/etc',
        },
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.worktreePath).not.toBe('/etc');
    });
  });

  // ── threads.setPermissionMode ──────────────────────────────

  describe('threads.setPermissionMode', () => {
    test('persists the mode and relays the update to the owner', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, {
        id: 't1',
        projectId: 'p1',
        userId: 'user-1',
        permissionMode: 'ask',
      });

      const res = await threads('user-1').mutate('setPermissionMode', {
        id: 't1',
        permissionMode: 'plan',
      });

      expect(res.status).toBe(200);
      expect((await res.json()).permissionMode).toBe('plan');
      const reloaded = await threads('user-1').query('get', { id: 't1' });
      expect((await reloaded.json()).permissionMode).toBe('plan');
      expect(relayCalls).toContainEqual({
        userId: 'user-1',
        event: {
          type: 'thread:updated',
          threadId: 't1',
          data: { permissionMode: 'plan' },
        },
      });
    });

    test('rejects an unknown permission mode', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });

      const res = await threads('user-1').mutate('setPermissionMode', {
        id: 't1',
        permissionMode: 'unsafe',
      });

      expect(res.status).toBe(400);
    });
  });

  // ── threads.setStatus ──────────────────────────────

  describe('threads.setStatus', () => {
    test('updates a valid status value', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });

      const res = await threads('user-1').mutate('setStatus', {
        id: 't1',
        value: 'running',
        reason: 'scheduler-dispatch',
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.status).toBe('running');
    });

    test('rejects an invalid status with 400', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });

      const res = await threads('user-1').mutate('setStatus', { id: 't1', value: 'not-a-status' });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toMatch(/Invalid status/);
    });

    test('returns 400 when value is missing', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });

      const res = await threads('user-1').mutate('setStatus', { id: 't1', reason: 'no value' });
      expect(res.status).toBe(400);
    });

    test('returns 404 for someone else’s thread (cross-tenant guard)', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-2', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-2' });

      const res = await threads('user-1').mutate('setStatus', { id: 't1', value: 'running' });
      expect(res.status).toBe(404);
    });
  });

  // ── threads.setStage ──────────────────────────────

  describe('threads.setStage', () => {
    test('updates a valid stage value', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });

      const res = await threads('user-1').mutate('setStage', {
        id: 't1',
        value: 'review',
        reason: 'agent-completed',
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.stage).toBe('review');
    });

    test('rejects an invalid stage with 400', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });

      const res = await threads('user-1').mutate('setStage', { id: 't1', value: 'shipped' });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toMatch(/Invalid stage/);
    });

    test('returns 404 for non-existent thread', async () => {
      const res = await threads('user-1').mutate('setStage', {
        id: 'missing',
        value: 'in_progress',
      });
      expect(res.status).toBe(404);
    });
  });

  // ── DELETE /api/threads/:id ────────────────────────────

  describe('DELETE /api/threads/:id', () => {
    test('deletes thread from DB', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });

      const res = await t.requestAs('user-1').delete('/api/threads/t1');
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);

      // Verify thread is gone
      const getRes = await threads('user-1').query('get', { id: 't1' });
      expect(getRes.status).toBe(404);
    });
  });

  // ── Comments ───────────────────────────────────────────

  describe('POST /api/threads/:id/comments', () => {
    test('creates a comment (201)', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });

      const res = await t.requestAs('user-1').post('/api/threads/t1/comments', {
        content: 'This is a comment',
      });
      expect(res.status).toBe(201);
      const body = await res.json();
      expect(body.content).toBe('This is a comment');
      expect(body.userId).toBe('user-1');
      expect(body.id).toBeTruthy();
      // Enriched with an author field (null when no user row is seeded).
      expect('user' in body).toBe(true);
      // Broadcasts a `thread:comment` to the thread's viewers for live append.
      const broadcast = threadViewerCalls.at(-1);
      expect(broadcast?.threadId).toBe('t1');
      expect(broadcast?.event.type).toBe('thread:comment');
      const comment = z.looseObject({ id: z.string() }).optional().parse(broadcast?.event.comment);
      expect(comment?.id).toBe(body.id);
    });

    test('returns 400 when content is missing', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });

      const res = await t.requestAs('user-1').post('/api/threads/t1/comments', {});
      expect(res.status).toBe(400);
    });
  });

  describe('GET /api/threads/:id/comments', () => {
    test('returns empty array when no comments', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });

      const res = await t.requestAs('user-1').get('/api/threads/t1/comments');
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toEqual([]);
    });

    test('returns comments after creation', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });

      // Create two comments
      await t.requestAs('user-1').post('/api/threads/t1/comments', { content: 'First' });
      await t.requestAs('user-1').post('/api/threads/t1/comments', { content: 'Second' });

      const res = await t.requestAs('user-1').get('/api/threads/t1/comments');
      const body = await res.json();
      expect(body).toHaveLength(2);
    });
  });

  describe('GET /api/threads/:id/comments — paging (#231)', () => {
    /** Seed `n` comments one second apart, `c0` the oldest. */
    function seedComments(n: number) {
      for (let i = 0; i < n; i++) {
        t.db
          .insert(t.schema.threadComments)
          .values({
            id: `c${i}`,
            threadId: 't1',
            userId: 'user-1',
            source: 'user',
            content: `comment ${i}`,
            createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
          })
          .run();
      }
    }

    test('returns at most the default page, the newest comments, oldest first', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
      seedComments(205);

      const res = await t.requestAs('user-1').get('/api/threads/t1/comments');
      const body: Array<{ id: string }> = await res.json();
      expect(body).toHaveLength(200);
      expect(body[0].id).toBe('c5');
      expect(body.at(-1)?.id).toBe('c204');
    });

    test('limit and offset walk back through older comments without overlap', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
      seedComments(5);

      const page = async (query: string) =>
        (await (await t.requestAs('user-1').get(`/api/threads/t1/comments?${query}`)).json()).map(
          (c: { id: string }) => c.id,
        );
      expect(await page('limit=2')).toEqual(['c3', 'c4']);
      expect(await page('limit=2&offset=2')).toEqual(['c1', 'c2']);
      expect(await page('limit=2&offset=4')).toEqual(['c0']);
      // Out-of-range paging is clamped, as on the other list queries.
      expect(await page('limit=0')).toEqual(['c4']);
    });

    test('answers only the ThreadComment fields', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
      seedComments(1);

      const res = await t.requestAs('user-1').get('/api/threads/t1/comments');
      const [comment] = await res.json();
      expect(Object.keys(comment).sort()).toEqual(
        ['content', 'createdAt', 'id', 'source', 'threadId', 'user', 'userId'].sort(),
      );
    });
  });

  describe('DELETE /api/threads/:id/comments/:commentId', () => {
    test('removes a comment', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });

      // Create then delete
      const createRes = await t.requestAs('user-1').post('/api/threads/t1/comments', {
        content: 'To remove',
      });
      const { id } = await createRes.json();

      const delRes = await t.requestAs('user-1').delete(`/api/threads/t1/comments/${id}`);
      expect(delRes.status).toBe(200);

      // Broadcasts a `thread:comment_deleted` with the id so viewers drop it live.
      const broadcast = threadViewerCalls.at(-1);
      expect(broadcast?.event.type).toBe('thread:comment_deleted');
      expect(broadcast?.event.commentId).toBe(id);

      // Verify it's gone
      const listRes = await t.requestAs('user-1').get('/api/threads/t1/comments');
      const body = await listRes.json();
      expect(body).toHaveLength(0);
    });

    test("cannot delete another thread's comment through a thread the caller owns", async () => {
      // Regression: the delete was keyed on commentId only, so the owner of t1
      // could delete any comment anywhere by pairing t1 with a foreign id.
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedProject(t.db, { id: 'p2', userId: 'user-2', path: '/b' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
      seedThread(t.db, { id: 't2', projectId: 'p2', userId: 'user-2' });

      const createRes = await t.requestAs('user-2').post('/api/threads/t2/comments', {
        content: 'Victim comment',
      });
      const { id } = await createRes.json();

      const delRes = await t.requestAs('user-1').delete(`/api/threads/t1/comments/${id}`);
      expect(delRes.status).toBe(404);
      expect(threadViewerCalls.some((c) => c.event.type === 'thread:comment_deleted')).toBe(false);

      const listRes = await t.requestAs('user-2').get('/api/threads/t2/comments');
      expect(await listRes.json()).toHaveLength(1);
    });
  });

  // ── Queue operations ───────────────────────────────────

  describe('GET /api/threads/:id/queue', () => {
    test('returns empty queue', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });

      const res = await t.requestAs('user-1').get('/api/threads/t1/queue');
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toEqual([]);
    });

    test('returns queued messages', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
      seedMessageQueue(t.db, {
        id: 'q1',
        threadId: 't1',
        content: 'Queued msg',
        sortOrder: 0,
      });

      const res = await t.requestAs('user-1').get('/api/threads/t1/queue');
      const body = await res.json();
      expect(body).toHaveLength(1);
      expect(body[0].content).toBe('Queued msg');
      expect(body[0].imageCount).toBeUndefined();
    });

    test('says how many images a queued message carries, without their data', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
      seedMessageQueue(t.db, {
        id: 'q1',
        threadId: 't1',
        content: 'Look at this',
        images: JSON.stringify([
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA' } },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'BBB' } },
        ]),
      });

      const res = await t.requestAs('user-1').get('/api/threads/t1/queue');
      const body = await res.json();
      expect(body[0].imageCount).toBe(2);
      expect(body[0].images).toBeUndefined();
    });
  });

  describe('the owner controls the queue', () => {
    const contents = async () =>
      (await (await t.requestAs('user-1').get('/api/threads/t1/queue')).json()).map(
        (message: { content: string }) => message.content,
      );

    beforeEach(() => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
      ['a', 'b', 'c'].forEach((content, sortOrder) =>
        seedMessageQueue(t.db, { id: `q-${content}`, threadId: 't1', content, sortOrder }),
      );
    });

    test('pauses, reorders and clears it, telling every viewer', async () => {
      const paused = await threads('user-1').mutate('pauseQueue', { id: 't1' });
      expect(paused.data).toEqual({ queuedCount: 3, paused: true });
      expect((await threads('user-1').query('get', { id: 't1' })).data.queuePaused).toBe(true);

      await threads('user-1').mutate('reorderQueue', { id: 't1', messageIds: ['q-c', 'q-a'] });
      expect(await contents()).toEqual(['c', 'a', 'b']);
      expect(threadViewerCalls.at(-1)?.event).toMatchObject({
        type: 'thread:queue_update',
        data: { queuedCount: 3, paused: true, nextMessage: 'c', reordered: true },
      });

      const cleared = await threads('user-1').mutate('clearQueue', { id: 't1' });
      expect(cleared.data).toEqual({ queuedCount: 0, paused: false });
    });

    test('resumes it, and marks a message to send now', async () => {
      await threads('user-1').mutate('pauseQueue', { id: 't1' });
      // No runner is connected in this test, so the start itself answers 502.
      const now = await t
        .requestAs('user-1')
        .post('/api/threads/t1/queue/run', { messageId: 'q-c' });
      expect(now.status).toBe(502);
      expect(await contents()).toEqual(['c', 'a', 'b']);
      expect(threadViewerCalls.at(-1)?.event).toMatchObject({ data: { paused: true } });

      await t.requestAs('user-1').post('/api/threads/t1/queue/run', {});
      expect(threadViewerCalls.at(-1)?.event).toMatchObject({ data: { paused: false } });

      const gone = await t
        .requestAs('user-1')
        .post('/api/threads/t1/queue/run', { messageId: 'missing' });
      expect(gone.status).toBe(404);
    });

    test('nobody else can', async () => {
      const other = threads('user-2');
      expect((await other.mutate('pauseQueue', { id: 't1' })).status).toBe(404);
      expect((await other.mutate('clearQueue', { id: 't1' })).status).toBe(404);
      expect((await other.mutate('reorderQueue', { id: 't1', messageIds: ['q-c'] })).status).toBe(
        404,
      );
      expect((await t.requestAs('user-2').post('/api/threads/t1/queue/run', {})).status).toBe(404);
      expect(await contents()).toEqual(['a', 'b', 'c']);
    });
  });

  describe('DELETE /api/threads/:id/queue/:messageId', () => {
    test('cancels a queued message', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
      seedMessageQueue(t.db, { id: 'q1', threadId: 't1', content: 'Cancel me' });

      const res = await t.requestAs('user-1').delete('/api/threads/t1/queue/q1');
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.queuedCount).toBe(0);
    });

    test('returns 404 when caller does not own the thread (C1 IDOR)', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
      seedMessageQueue(t.db, { id: 'q1', threadId: 't1', content: 'Theirs' });

      const res = await t.requestAs('user-2').delete('/api/threads/t1/queue/q1');
      expect(res.status).toBe(404);

      // Verify the queued message was NOT cancelled.
      const list = await t.requestAs('user-1').get('/api/threads/t1/queue');
      const body = await list.json();
      expect(body).toHaveLength(1);
    });

    test('does not cancel when messageId belongs to a different thread', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
      seedThread(t.db, { id: 't2', projectId: 'p1', userId: 'user-1' });
      seedMessageQueue(t.db, { id: 'q1', threadId: 't2', content: 'In t2' });

      const res = await t.requestAs('user-1').delete('/api/threads/t1/queue/q1');
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(false);

      // q1 still exists in t2.
      const list = await t.requestAs('user-1').get('/api/threads/t2/queue');
      const lbody = await list.json();
      expect(lbody).toHaveLength(1);
    });
  });

  describe('PATCH /api/threads/:id/queue/:messageId', () => {
    test('updates queued message content', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
      seedMessageQueue(t.db, { id: 'q1', threadId: 't1', content: 'Original' });

      const res = await t.requestAs('user-1').patch('/api/threads/t1/queue/q1', {
        content: 'Updated content',
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.message.content).toBe('Updated content');
    });

    test('returns 400 when content is missing', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
      seedMessageQueue(t.db, { id: 'q1', threadId: 't1' });

      const res = await t.requestAs('user-1').patch('/api/threads/t1/queue/q1', {});
      expect(res.status).toBe(400);
    });

    test('returns 404 when caller does not own the thread (C1 IDOR)', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
      seedMessageQueue(t.db, { id: 'q1', threadId: 't1', content: 'Theirs' });

      const res = await t.requestAs('user-2').patch('/api/threads/t1/queue/q1', {
        content: 'pwned',
      });
      expect(res.status).toBe(404);

      const list = await t.requestAs('user-1').get('/api/threads/t1/queue');
      const body = await list.json();
      expect(body[0].content).toBe('Theirs');
    });

    test('does not update when messageId belongs to a different thread', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
      seedThread(t.db, { id: 't2', projectId: 'p1', userId: 'user-1' });
      seedMessageQueue(t.db, { id: 'q1', threadId: 't2', content: 'In t2' });

      const res = await t.requestAs('user-1').patch('/api/threads/t1/queue/q1', {
        content: 'pwned',
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(false);

      const list = await t.requestAs('user-1').get('/api/threads/t2/queue');
      const lbody = await list.json();
      expect(lbody[0].content).toBe('In t2');
    });
  });

  // ── Search ─────────────────────────────────────────────

  describe('threads.searchContent', () => {
    test('returns empty when query is blank', async () => {
      const res = await threads('user-1').query('searchContent', { q: '' });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.threadIds).toEqual([]);
    });

    test('returns matching thread IDs via LIKE search', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
      seedMessage(t.db, {
        id: 'msg1',
        threadId: 't1',
        role: 'assistant',
        content: 'The quick brown fox jumps over the lazy dog',
      });

      const res = await threads('user-1').query('searchContent', {
        q: 'brown fox',
        projectId: 'p1',
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.threadIds).toContain('t1');
      expect(body.snippets['t1']).toBeTruthy();
    });

    test('matches accented message content when the query omits accents', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
      seedMessage(t.db, {
        id: 'msg1',
        threadId: 't1',
        role: 'assistant',
        content: 'La niña tomó café después del almuerzo',
      });

      const res = await threads('user-1').query('searchContent', { q: 'nina', projectId: 'p1' });

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.threadIds).toContain('t1');
      expect(body.snippets['t1']).toContain('niña tomó café');
    });

    test('matches thread titles and answers with the matching rows', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1', title: 'Fix login flicker' });
      seedThread(t.db, { id: 't2', projectId: 'p1', userId: 'user-1', title: 'Unrelated' });

      const res = await threads('user-1').query('searchContent', { q: 'flicker' });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.threadIds).toEqual(['t1']);
      expect(
        body.threads.map((th: { id: string; archived: boolean }) => [th.id, th.archived]),
      ).toEqual([['t1', false]]);
    });

    test('does not return other users threads', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-2', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-2' });
      seedMessage(t.db, {
        id: 'msg1',
        threadId: 't1',
        content: 'secret brown fox content',
      });

      const res = await threads('user-1').query('searchContent', { q: 'brown fox' });
      expect(res.status).toBe(200);
      expect((await res.json()).threadIds).toEqual([]);
    });
  });

  describe('threads.scratch', () => {
    test('returns only the caller scratch threads', async () => {
      seedThread(t.db, {
        id: 's1',
        userId: 'user-1',
        isScratch: 1,
        projectId: null,
        title: 'My scratch',
      });
      seedThread(t.db, {
        id: 's2',
        userId: 'user-2',
        isScratch: 1,
        projectId: null,
        title: 'Their scratch',
      });

      const res = await threads('user-1').query('scratch');
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.threads).toHaveLength(1);
      expect(body.threads[0].id).toBe('s1');
    });
  });

  // The archived listing is served only over tRPC (`threads.archived`).
  describe('threads.archived', () => {
    test('lists archived threads for the caller', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, {
        id: 't1',
        projectId: 'p1',
        userId: 'user-1',
        title: 'Old work',
        archived: 1,
      });
      seedThread(t.db, {
        id: 't2',
        projectId: 'p1',
        userId: 'user-1',
        title: 'Active',
        archived: 0,
      });

      seedThread(t.db, {
        id: 't3',
        projectId: 'p1',
        userId: 'user-2',
        title: 'Someone else',
        archived: 1,
      });

      const res = await t.app.request(`/api/trpc/threads.archived`, {
        headers: { 'X-Test-User-Id': 'user-1' },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()).result.data;
      expect(body.threads).toHaveLength(1);
      expect(body.threads[0].id).toBe('t1');
    });
  });

  describe('threads.messages', () => {
    test('returns paginated messages for the owner', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
      seedMessage(t.db, { id: 'm1', threadId: 't1', content: 'One' });
      seedMessage(t.db, { id: 'm2', threadId: 't1', content: 'Two' });

      const res = await threads('user-1').query('messages', { id: 't1' });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.messages).toHaveLength(2);
    });

    test('returns 404 for cross-tenant access', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-2', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-2' });

      const res = await threads('user-1').query('messages', { id: 't1' });
      expect(res.status).toBe(404);
    });
  });

  describe('threads.searchMessages', () => {
    test('searches within a thread', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
      seedMessage(t.db, {
        id: 'm1',
        threadId: 't1',
        content: 'findme needle',
      });

      const res = await threads('user-1').query('searchMessages', { id: 't1', q: 'findme' });
      expect(res.status).toBe(200);
      expect((await res.json()).results).toHaveLength(1);
    });

    test('answers occurrence counts, not message content', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
      seedMessage(t.db, { id: 'm1', threadId: 't1', content: 'Findme findme FINDME' });

      const insensitive = await (
        await threads('user-1').query('searchMessages', { id: 't1', q: ' findme ' })
      ).json();
      expect(insensitive.results).toEqual([
        expect.objectContaining({ messageId: 'm1', matchCount: 3 }),
      ]);
      expect(insensitive.results[0]).not.toHaveProperty('content');

      const sensitive = await (
        await threads('user-1').query('searchMessages', {
          id: 't1',
          q: 'findme',
          caseSensitive: true,
        })
      ).json();
      expect(sensitive.results).toEqual([
        expect.objectContaining({ messageId: 'm1', matchCount: 1 }),
      ]);
    });

    test('returns empty results for blank query', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });

      const res = await threads('user-1').query('searchMessages', { id: 't1', q: '' });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ results: [] });
    });
  });

  describe('GET /api/threads/:id/events', () => {
    test('returns persisted thread events for the owner', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
      seedThreadEvent(t.db, {
        id: 'ev-1',
        threadId: 't1',
        eventType: 'workflow:step',
        data: '{"step":"review"}',
      });

      const res = await t.requestAs('user-1').get('/api/threads/t1/events');
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.events).toHaveLength(1);
      expect(body.events[0].type).toBe('workflow:step');
    });

    test("leaves out the runner's agent events stored beside the timeline", async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
      seedThreadEvent(t.db, { id: 'ev-out', threadId: 't1', eventType: 'turn_outcome' });
      seedThreadEvent(t.db, { id: 'ev-tool', threadId: 't1', eventType: 'agent:tool_output' });
      seedThreadEvent(t.db, { id: 'ev-usage', threadId: 't1', eventType: 'agent:context_usage' });
      seedThreadEvent(t.db, { id: 'ev-git', threadId: 't1', eventType: 'git:commit' });

      const res = await t.requestAs('user-1').get('/api/threads/t1/events');
      expect(res.status).toBe(200);
      const types = (await res.json()).events.map((e: { type: string }) => e.type).sort();
      expect(types).toEqual(['git:commit', 'turn_outcome']);
    });

    test('returns 404 for cross-tenant access', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-2', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-2' });

      const res = await t.requestAs('user-1').get('/api/threads/t1/events');
      expect(res.status).toBe(404);
    });
  });

  describe('GET /api/threads/:id/touched-files', () => {
    test('returns unique file paths from Write/Edit tool calls', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });
      seedMessage(t.db, { id: 'm1', threadId: 't1' });
      seedToolCall(t.db, {
        id: 'tc1',
        messageId: 'm1',
        name: 'Write',
        input: JSON.stringify({ file_path: 'src/a.ts' }),
      });
      seedToolCall(t.db, {
        id: 'tc2',
        messageId: 'm1',
        name: 'Edit',
        input: JSON.stringify({ file_path: 'src/b.ts' }),
      });

      const res = await t.requestAs('user-1').get('/api/threads/t1/touched-files');
      expect(res.status).toBe(200);
      expect((await res.json()).files).toEqual(['src/a.ts', 'src/b.ts']);
    });
  });

  describe('POST /api/threads/:id/scheduler/workflow-event', () => {
    test('is refused: the route went away with the thread scheduler', async () => {
      const res = await t.requestAs('user-1').post('/api/threads/t-any/scheduler/workflow-event', {
        event: 'workflow:step',
        data: { step: 1 },
      });
      expect(res.status).toBe(404);
      expect(relayCalls).toHaveLength(0);
    });
  });

  describe('POST /api/threads/:id/workflow-event', () => {
    test('persists and acknowledges a workflow event', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });

      const res = await t.requestAs('user-1').post('/api/threads/t1/workflow-event', {
        type: 'workflow:notify',
        data: { message: 'Step done' },
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.eventId).toBeTruthy();

      const events = await t.requestAs('user-1').get('/api/threads/t1/events');
      expect((await events.json()).events).toHaveLength(1);
    });

    test('rejects non-workflow event types', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1' });

      const res = await t.requestAs('user-1').post('/api/threads/t1/workflow-event', {
        type: 'agent:result',
      });
      expect(res.status).toBe(400);
    });

    test('returns 404 for cross-tenant post', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-2', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-2' });

      const res = await t.requestAs('user-1').post('/api/threads/t1/workflow-event', {
        type: 'workflow:notify',
      });
      expect(res.status).toBe(404);
    });
  });

  describe('GET /api/threads/:id/comments — tenant isolation', () => {
    test('returns 404 for cross-tenant comment list', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-2', path: '/a' });
      seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-2' });

      const res = await t.requestAs('user-1').get('/api/threads/t1/comments');
      expect(res.status).toBe(404);
    });
  });

  describe('PATCH /api/threads/:id/stage — history', () => {
    test('records stage history on valid transition', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, {
        id: 't-history',
        projectId: 'p1',
        userId: 'user-1',
        stage: 'backlog',
      });

      const res = await threads('user-1').mutate('setStage', {
        id: 't-history',
        value: 'in_progress',
      });
      expect(res.status).toBe(200);

      const rows = await t.db
        .select()
        .from(t.schema.stageHistory)
        .where(eq(t.schema.stageHistory.threadId, 't-history'));
      expect(rows.length).toBeGreaterThanOrEqual(1);
      expect(rows.some((r) => r.fromStage === 'backlog' && r.toStage === 'in_progress')).toBe(true);
    });
  });

  // The Kanban board sends stage moves and archive/unarchive through the
  // generic PATCH /:id route. It must record the movement trail and broadcast
  // thread:stage-changed so every tab updates live (regression: drags used to
  // be silent — no history, no cross-tab sync — and the card "bounced" back).
  describe('PATCH /api/threads/:id — stage movement trail + events', () => {
    function stageEvents() {
      return relayCalls.filter((c) => c.event.type === 'thread:stage-changed');
    }

    test('records history and emits thread:stage-changed on a drag stage move', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, {
        id: 't-move',
        projectId: 'p1',
        userId: 'user-1',
        stage: 'backlog',
      });

      const res = await threads('user-1').mutate('update', {
        id: 't-move',
        data: { stage: 'in_progress' },
      });
      expect(res.status).toBe(200);

      const rows = await t.db
        .select()
        .from(t.schema.stageHistory)
        .where(eq(t.schema.stageHistory.threadId, 't-move'));
      expect(rows.some((r) => r.fromStage === 'backlog' && r.toStage === 'in_progress')).toBe(true);

      const events = stageEvents();
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        userId: 'user-1',
        event: {
          type: 'thread:stage-changed',
          threadId: 't-move',
          data: { fromStage: 'backlog', toStage: 'in_progress', projectId: 'p1' },
        },
      });
    });

    test('archiving emits a transition to "archived" and records it', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, {
        id: 't-arch',
        projectId: 'p1',
        userId: 'user-1',
        stage: 'review',
        archived: 0,
      });

      const res = await threads('user-1').mutate('update', {
        id: 't-arch',
        data: { archived: true },
      });
      expect(res.status).toBe(200);

      const rows = await t.db
        .select()
        .from(t.schema.stageHistory)
        .where(eq(t.schema.stageHistory.threadId, 't-arch'));
      expect(rows.some((r) => r.fromStage === 'review' && r.toStage === 'archived')).toBe(true);

      const events = stageEvents();
      expect(events).toHaveLength(1);
      expect(events[0]!.event.data).toMatchObject({
        fromStage: 'review',
        toStage: 'archived',
        projectId: 'p1',
      });
    });

    test('unarchiving a thread whose stage is already "archived" emits no stage move', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, {
        id: 't-stuck',
        projectId: 'p1',
        userId: 'user-1',
        stage: 'archived',
        archived: 1,
      });

      const res = await threads('user-1').mutate('update', {
        id: 't-stuck',
        data: { archived: false },
      });
      expect(res.status).toBe(200);
      // From "archived" to "archived" is not a move. (The repository keeps its
      // own history row for the unarchive; this checks the route's event.)
      expect(stageEvents()).toHaveLength(0);
    });

    test('unarchiving emits a transition back from "archived"', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, {
        id: 't-unarch',
        projectId: 'p1',
        userId: 'user-1',
        stage: 'review',
        archived: 1,
      });

      const res = await threads('user-1').mutate('update', {
        id: 't-unarch',
        data: { archived: false },
      });
      expect(res.status).toBe(200);

      const events = stageEvents();
      expect(events).toHaveLength(1);
      expect(events[0]!.event.data).toMatchObject({
        fromStage: 'archived',
        toStage: 'review',
        projectId: 'p1',
      });
    });

    test('a no-op stage PATCH (same stage) records nothing and emits nothing', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, {
        id: 't-same',
        projectId: 'p1',
        userId: 'user-1',
        stage: 'backlog',
      });

      const res = await threads('user-1').mutate('update', {
        id: 't-same',
        data: { stage: 'backlog' },
      });
      expect(res.status).toBe(200);

      const rows = await t.db
        .select()
        .from(t.schema.stageHistory)
        .where(eq(t.schema.stageHistory.threadId, 't-same'));
      expect(rows).toHaveLength(0);
      expect(stageEvents()).toHaveLength(0);
    });

    test('a non-stage PATCH (title only) emits no stage event', async () => {
      seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
      seedThread(t.db, {
        id: 't-title',
        projectId: 'p1',
        userId: 'user-1',
        stage: 'backlog',
      });

      const res = await threads('user-1').mutate('update', {
        id: 't-title',
        data: { title: 'Renamed' },
      });
      expect(res.status).toBe(200);
      expect(stageEvents()).toHaveLength(0);
    });
  });
});
