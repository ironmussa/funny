/**
 * What the browser gets of a queued message, and the reads of the queue, on the
 * real repository module (message-queue-repository.test.ts repeats its queries).
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import {
  enqueue,
  queueCount,
  queuedImages,
  toQueuedMessage,
  type QueueEntry,
} from '../../services/message-queue-repository.js';
import { createTestDb, seedProject, seedThread } from '../helpers/test-db.js';

const entry = (over: Partial<QueueEntry> = {}): QueueEntry => ({
  id: 'q1',
  threadId: 't1',
  content: 'run the tests',
  provider: null,
  model: null,
  permissionMode: null,
  images: null,
  allowedTools: null,
  disallowedTools: null,
  fileReferences: null,
  threadMessage: null,
  sortOrder: 2,
  createdAt: '2026-12-28T00:00:00.000Z',
  ...over,
});

const PLAIN = {
  id: 'q1',
  threadId: 't1',
  content: 'run the tests',
  sortOrder: 2,
  createdAt: '2026-12-28T00:00:00.000Z',
};

describe('toQueuedMessage', () => {
  test('a message with no choices carries none', () => {
    expect(toQueuedMessage(entry())).toStrictEqual(PLAIN);
  });

  test('its choices and image count go to the browser; images, tools and files do not', () => {
    const message = toQueuedMessage(
      entry({
        provider: 'claude',
        model: 'opus',
        permissionMode: 'plan',
        images: JSON.stringify([{ data: 'aaa' }, { data: 'bbb' }]),
        allowedTools: '["Bash"]',
        disallowedTools: '["Edit"]',
        fileReferences: '[{"path":"/home/me/x"}]',
      }),
    );
    expect(message).toStrictEqual({
      ...PLAIN,
      provider: 'claude',
      model: 'opus',
      permissionMode: 'plan',
      imageCount: 2,
    });
  });

  test('an empty or unreadable image list counts as no image', () => {
    for (const images of ['[]', '{"not":"a list"}', 'not json']) {
      expect(toQueuedMessage(entry({ images }))).toStrictEqual(PLAIN);
    }
  });
});

describe('reads of the queue', () => {
  beforeEach(async () => {
    const { db, schema, sqlite } = createTestDb();
    const { setConnection } = await import('../../db/index.js');
    setConnection({ db, schema, sqlite, mode: 'sqlite', close: async () => sqlite.close() });
    seedProject(db, { id: 'p1', userId: 'alice' });
    seedThread(db, { id: 't1', projectId: 'p1', userId: 'alice' });
    seedThread(db, { id: 't2', projectId: 'p1', userId: 'alice' });
  });

  test("a message's images are read only through its own thread", async () => {
    const withImage = await enqueue('t1', { content: 'look', images: '[{"data":"aaa"}]' });
    const without = await enqueue('t1', { content: 'no image' });

    expect(await queuedImages('t1', withImage.id)).toBe('[{"data":"aaa"}]');
    // Another thread's viewer must not read them with the message's id.
    expect(await queuedImages('t2', withImage.id)).toBeNull();
    expect(await queuedImages('t1', without.id)).toBeNull();
    expect(await queuedImages('t1', 'missing')).toBeNull();
  });

  test('the count is per thread', async () => {
    await enqueue('t1', { content: 'one' });
    await enqueue('t1', { content: 'two' });
    await enqueue('t2', { content: 'other' });
    expect(await queueCount('t1')).toBe(2);
    expect(await queueCount('t2')).toBe(1);
    expect(await queueCount('missing')).toBe(0);
  });
});
