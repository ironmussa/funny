/**
 * openspec `message-image-references`: a thread read sends its images as URLs
 * when asked to, and each URL answers only to who may view the thread.
 */
import { mockCoreGitRepoChecks } from '../helpers/module-mocks.js';

process.env.RUNNER_AUTH_SECRET = 'test-secret';

mockCoreGitRepoChecks();

import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';

import type { MessageImage } from '@funny/shared';
import { sql } from 'drizzle-orm';

import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { seedMessage, seedMessageQueue, seedProject, seedThread } from '../helpers/test-db.js';

const PNG = Buffer.from('not really a png').toString('base64');
const image = (data: string, mediaType = 'image/png') => ({
  type: 'image',
  source: { type: 'base64', media_type: mediaType, data },
});
const stored = JSON.stringify([image(PNG), image(PNG, 'text/html')]);

interface ThreadRead {
  id: string;
  limit?: number;
  messageLimit?: number;
  imageRefs?: boolean;
}

describe('message images', () => {
  let t: TestApp;

  const query = async (path: 'get' | 'messages', input: ThreadRead) => {
    const res = await t.app.request(
      `/api/trpc/threads.${path}?input=${encodeURIComponent(JSON.stringify(input))}`,
      { headers: { 'X-Test-User-Id': 'user-1' } },
    );
    expect(res.status).toBe(200);
    return (await res.json()).result.data;
  };
  const load = (userId: string, url: string, headers: Record<string, string> = {}) =>
    t.app.request(url, { headers: { 'X-Test-User-Id': userId, ...headers } });
  const urlOf = async () => {
    const detail = await query('get', { id: 't1', imageRefs: true });
    return String(detail.messages[0].images[0].source.url);
  };

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(() => {
    t.cleanup();
    t.db.run(sql`DELETE FROM thread_shares`);
    t.db.run(sql`DELETE FROM resource_grants`);
    seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/tmp/p1' });
    seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1', status: 'completed' });
    seedMessage(t.db, { id: 'm1', threadId: 't1', images: stored });
    seedThread(t.db, { id: 't2', projectId: 'p1', userId: 'user-2', status: 'completed' });
    seedMessage(t.db, { id: 'm2', threadId: 't2', images: stored });
  });

  test('a client that asks for references gets no base64 of a served image', async () => {
    const detail = await query('get', { id: 't1', messageLimit: 10, imageRefs: true });
    const page = await query('messages', { id: 't1', limit: 10, imageRefs: true });
    for (const message of [detail.messages[0], detail.lastUserMessage, page.messages[0]]) {
      const [first, second]: MessageImage[] = message.images;
      expect(first.source).toEqual({
        type: 'url',
        media_type: 'image/png',
        url: expect.stringMatching(/^\/api\/threads\/t1\/messages\/m1\/images\/0\?v=[\w-]{22}$/),
        base64Length: PNG.length,
      });
      // A type that is not an attachment's is not served, so it stays as it was.
      expect(second.source.type).toBe('base64');
    }
  });

  test('a client that does not ask gets the stored images', async () => {
    const detail = await query('get', { id: 't1' });
    const page = await query('messages', { id: 't1', limit: 10 });
    expect(detail.messages[0].images).toEqual(JSON.parse(stored));
    expect(page.messages[0].images).toEqual(JSON.parse(stored));
  });

  test("an idle thread keeps its draft's images whole", async () => {
    seedThread(t.db, { id: 'draft', projectId: 'p1', userId: 'user-1', status: 'idle' });
    seedMessage(t.db, { id: 'm-draft', threadId: 'draft', images: stored });
    const detail = await query('get', { id: 'draft', imageRefs: true });
    const page = await query('messages', { id: 'draft', limit: 10, imageRefs: true });
    expect(detail.messages[0].images).toEqual(JSON.parse(stored));
    expect(page.messages[0].images).toEqual(JSON.parse(stored));
  });

  test('the owner gets the bytes, and 304 for the copy the browser kept', async () => {
    const url = await urlOf();
    const res = await load('user-1', url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('cache-control')).toBe('private, no-cache');
    expect(Buffer.from(await res.arrayBuffer()).toString('base64')).toBe(PNG);

    const again = await load('user-1', url, { 'If-None-Match': res.headers.get('etag') ?? '' });
    expect(again.status).toBe(304);
    expect(await again.text()).toBe('');
  });

  test('a view sharee gets it, until the share is removed', async () => {
    const { repos } = await import('../../db/repos.js');
    const url = await urlOf();
    await repos.threadShares().createShare({
      threadId: 't1',
      sharedWithUserId: 'user-2',
      sharedByUserId: 'user-1',
      level: 'view',
    });
    const res = await load('user-2', url);
    expect(res.status).toBe(200);
    const kept = { 'If-None-Match': res.headers.get('etag') ?? '' };

    await repos.threadShares().deleteShare('t1', 'user-2');
    expect((await load('user-2', url, kept)).status).toBe(404);
  });

  test('a stranger gets 404, also with the ETag', async () => {
    const url = await urlOf();
    const version = new URL(url, 'http://funny').searchParams.get('v');
    expect((await load('user-2', url)).status).toBe(404);
    expect((await load('user-2', url, { 'If-None-Match': `"${version}"` })).status).toBe(404);
  });

  test("a queued message's image answers to who may view the thread, and to nobody else", async () => {
    seedMessageQueue(t.db, { id: 'q1', threadId: 't1', images: stored });
    seedMessageQueue(t.db, { id: 'q2', threadId: 't2', images: stored });
    const url = '/api/threads/t1/queue/q1/images/0';
    const res = await load('user-1', url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await res.arrayBuffer()).toString('base64')).toBe(PNG);

    expect((await load('user-2', url)).status).toBe(404);
    // Another thread's queued message, a type that is not served, and no such image.
    expect((await load('user-1', '/api/threads/t1/queue/q2/images/0')).status).toBe(404);
    expect((await load('user-1', '/api/threads/t1/queue/q1/images/1')).status).toBe(404);
    expect((await load('user-1', '/api/threads/t1/queue/q1/images/9')).status).toBe(404);
  });

  test("another thread's message, a missing image and an unknown type answer 404", async () => {
    // user-1 asks through their own thread for user-2's message.
    expect((await load('user-1', '/api/threads/t1/messages/m2/images/0')).status).toBe(404);
    expect((await load('user-1', '/api/threads/t1/messages/m1/images/1')).status).toBe(404);
    expect((await load('user-1', '/api/threads/t1/messages/m1/images/9')).status).toBe(404);
    expect((await load('user-1', '/api/threads/t1/messages/m1/images/x')).status).toBe(404);
  });
});
