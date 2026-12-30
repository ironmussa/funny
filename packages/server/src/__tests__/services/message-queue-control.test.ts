/**
 * The owner's control of a thread's follow-up queue (pause, send now, order),
 * on the real repository: what a dequeue gives, whatever runner asks.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import {
  cancel,
  clear,
  dequeue,
  enqueue,
  listQueue,
  markSendNow,
  pause,
  peek,
  reorder,
  resume,
} from '../../services/message-queue-repository.js';
import { createTestDb, seedProject, seedThread } from '../helpers/test-db.js';

const queueOf = async (threadId: string) => (await listQueue(threadId)).map((e) => e.content);
const queueUp = async (...contents: string[]) => {
  const ids: Record<string, string> = {};
  for (const content of contents) ids[content] = (await enqueue('t1', { content })).id;
  return ids;
};

beforeEach(async () => {
  const { db, schema, sqlite } = createTestDb();
  const { setConnection } = await import('../../db/index.js');
  setConnection({ db, schema, sqlite, mode: 'sqlite', close: async () => sqlite.close() });
  seedProject(db, { id: 'p1', userId: 'alice' });
  seedThread(db, { id: 't1', projectId: 'p1', userId: 'alice' });
  seedThread(db, { id: 't2', projectId: 'p1', userId: 'alice' });
});

describe('a paused queue', () => {
  test('gives nothing until it is resumed, and takes new messages', async () => {
    await queueUp('a');
    expect(await pause('t1')).toBe(true);
    expect(await dequeue('t1')).toBeNull();
    await queueUp('b');
    expect((await peek('t1'))?.queuePaused).toBe(true);
    await resume('t1');
    expect((await dequeue('t1'))?.content).toBe('a');
    expect((await dequeue('t1'))?.content).toBe('b');
  });

  test('does not hold another thread', async () => {
    await queueUp('a');
    await enqueue('t2', { content: 'other' });
    await pause('t1');
    expect((await dequeue('t2'))?.content).toBe('other');
  });

  test('gives a message sent now, and stays paused for the rest', async () => {
    const ids = await queueUp('a', 'b');
    await pause('t1');
    expect(await markSendNow(ids.b!, 't1')).toBe(true);
    expect((await dequeue('t1'))?.content).toBe('b');
    expect(await dequeue('t1')).toBeNull();
    expect(await queueOf('t1')).toEqual(['a']);
  });

  test('is no longer paused once it is empty', async () => {
    const empty: [string, (id: string) => Promise<unknown>][] = [
      ['cancelled', (id) => cancel(id, 't1')],
      ['cleared', () => clear('t1')],
      ['sent now', async (id) => (await markSendNow(id, 't1')) && dequeue('t1')],
    ];
    for (const [how, emptyIt] of empty) {
      const { a } = await queueUp('a');
      await pause('t1');
      await emptyIt(a!);
      await queueUp('next');
      expect([how, (await dequeue('t1'))?.content]).toEqual([how, 'next']);
    }
  });

  test('an empty queue cannot be paused', async () => {
    expect(await pause('t1')).toBe(false);
    await queueUp('a');
    expect((await dequeue('t1'))?.content).toBe('a');
  });
});

describe('the order of the queue', () => {
  test('follows the owner, with messages queued meanwhile at the end', async () => {
    const ids = await queueUp('a', 'b', 'c', 'late');
    await reorder('t1', [ids.c!, 'no-longer-queued', ids.a!, ids.b!]);
    expect(await queueOf('t1')).toEqual(['c', 'a', 'b', 'late']);
    await queueUp('newest');
    expect((await queueOf('t1')).at(-1)).toBe('newest');
  });

  test("never moves another thread's messages", async () => {
    await queueUp('a', 'b');
    const other = await enqueue('t2', { content: 'other' });
    await reorder('t1', [other.id]);
    expect(await queueOf('t1')).toEqual(['a', 'b']);
    expect(await markSendNow(other.id, 't1')).toBe(false);
  });

  test('a message put back after a failed start returns to its place', async () => {
    await queueUp('a', 'b');
    const taken = await dequeue('t1');
    await enqueue('t1', { content: taken!.content, sortOrder: taken!.sortOrder });
    expect(await queueOf('t1')).toEqual(['a', 'b']);
  });
});
