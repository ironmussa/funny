/**
 * The queue's writes against each other, through the real repository on the
 * migrated test DB. A cancel or an edit racing the dequeue that ends a turn
 * either lands before the dequeue (the agent gets the change) or reports the
 * message gone; it never reports success while the agent gets the original.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import {
  cancel,
  dequeue,
  enqueue,
  listQueue,
  update,
} from '../../services/message-queue-repository.js';
import { createTestDb, seedProject, seedThread } from '../helpers/test-db.js';

beforeEach(async () => {
  const testDb = createTestDb();
  const { setConnection } = await import('../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  seedProject(testDb.db, { id: 'p1', userId: 'alice' });
  seedThread(testDb.db, { id: 't1', projectId: 'p1', userId: 'alice' });
});

describe('a queued message raced by the dequeue at the end of a turn', () => {
  test('an edit that reports success is the content the agent gets', async () => {
    const queued = await enqueue('t1', { content: 'original' });
    const [delivered, edited] = await Promise.all([
      dequeue('t1'),
      update(queued.id, 't1', 'edited'),
    ]);
    expect(delivered?.content).toBe(edited ? 'edited' : 'original');
  });

  test('a cancel that reports success means nothing was delivered', async () => {
    await enqueue('t1', { content: 'original' });
    const [queued] = await listQueue('t1');
    const [delivered, cancelled] = await Promise.all([dequeue('t1'), cancel(queued!.id, 't1')]);
    expect(cancelled && delivered !== null).toBe(false);
  });

  test('two dequeues never deliver the same message', async () => {
    await enqueue('t1', { content: 'a' });
    await enqueue('t1', { content: 'b' });
    const [first, second] = await Promise.all([dequeue('t1'), dequeue('t1')]);
    expect([first?.content, second?.content].sort()).toEqual(['a', 'b']);
  });

  // CodeRabbit on PR #666: dequeue gave up after five heads taken by another
  // writer and answered "empty" with messages still queued, so the turn-end
  // drain stopped. Seven dequeues read the same head each round; the last one
  // loses six times before it gets its message.
  test('a dequeue that keeps losing the head never answers empty while messages remain', async () => {
    const contents = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    for (const content of contents) await enqueue('t1', { content });

    const delivered = await Promise.all(contents.map(() => dequeue('t1')));

    expect(delivered.map((entry) => entry?.content).sort()).toEqual(contents);
    expect(await listQueue('t1')).toEqual([]);
  });

  test('another thread cannot cancel or edit the message', async () => {
    const queued = await enqueue('t1', { content: 'original' });
    expect(await cancel(queued.id, 't2')).toBe(false);
    expect(await update(queued.id, 't2', 'x')).toBeNull();
    expect((await dequeue('t1'))?.content).toBe('original');
  });
});
