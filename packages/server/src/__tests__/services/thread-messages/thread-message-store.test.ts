/**
 * The thread message store (openspec thread-to-thread-messages): the table
 * migration 153 creates, and every transition of its state machine as a
 * compare-and-set on the stored state.
 */
import { describe, expect, test } from 'bun:test';

import type { ThreadMessageState } from '@funny/shared/contracts/thread-messages';
import { THREAD_MESSAGE_STATES } from '@funny/shared/contracts/thread-messages';

import {
  createThreadMessageStore,
  nextThreadMessageState,
  THREAD_MESSAGE_TRANSITIONS,
  type ThreadMessageEvent,
} from '../../../services/thread-messages/thread-message-store.js';
import { createTestDb, seedProject, seedThread } from '../../helpers/test-db.js';

const EVENTS = Object.keys(THREAD_MESSAGE_TRANSITIONS) as ThreadMessageEvent[];

const LEGAL: Record<ThreadMessageEvent, [ThreadMessageState, ThreadMessageState]> = {
  send: ['held', 'delivering'],
  discard: ['held', 'discarded'],
  accepted: ['delivering', 'delivered'],
  deliveryFailed: ['delivering', 'held'],
  receiverGone: ['delivering', 'failed'],
};

function setup() {
  const { db } = createTestDb();
  let clock = Date.parse('2026-11-30T10:00:00.000Z');
  let n = 0;
  const store = createThreadMessageStore(db, {
    newId: () => `m${++n}`,
    now: () => new Date(clock),
  });
  return { db, store, advance: (ms: number) => (clock += ms) };
}

const message = {
  ownerId: 'user-1',
  fromThreadId: 'a',
  toThreadId: 'b',
  content: 'please fix the findings',
  chainDepth: 1,
} as const;

describe('nextThreadMessageState', () => {
  for (const event of EVENTS) {
    for (const from of THREAD_MESSAGE_STATES) {
      const [legalFrom, to] = LEGAL[event];
      const expected = from === legalFrom ? to : null;
      test(`${event} from ${from} → ${expected ?? 'refused'}`, () => {
        expect(nextThreadMessageState(from, event)).toBe(expected);
      });
    }
  }
});

describe('thread message store', () => {
  test('migration 153 adds the table and the receiver switch, default off', async () => {
    const { db, store } = setup();
    seedProject(db);
    const thread = seedThread(db, { id: 'b' });
    const row = db.query.threads.findFirst({ where: (t, { eq }) => eq(t.id, thread.id) }).sync();
    expect(row?.acceptsThreadMessages).toBe(0);

    const stored = (await store.insert({ ...message, state: 'held' }))._unsafeUnwrap();
    expect((await store.get(stored.id))._unsafeUnwrap()).toEqual(stored);
    expect(stored).toMatchObject({ state: 'held', failure: null, decidedAt: null });
  });

  test('each transition moves only from its from-state', async () => {
    for (const event of EVENTS) {
      const [from, to] = LEGAL[event];
      for (const start of ['held', 'delivering'] as const) {
        const { store } = setup();
        const stored = (await store.insert({ ...message, state: start }))._unsafeUnwrap();
        const moved = (await store.transition(stored.id, event))._unsafeUnwrap();
        if (start === from) expect(moved?.state).toBe(to);
        else {
          expect(moved).toBeNull();
          expect((await store.get(stored.id))._unsafeUnwrap()?.state).toBe(start);
        }
      }
    }
  });

  test('two sends of one held message: one wins, the other finds it already sent', async () => {
    const { store } = setup();
    const stored = (await store.insert({ ...message, state: 'held' }))._unsafeUnwrap();
    const [first, second] = await Promise.all([
      store.transition(stored.id, 'send'),
      store.transition(stored.id, 'send'),
    ]);
    const outcomes = [first._unsafeUnwrap(), second._unsafeUnwrap()];
    expect(outcomes.filter((o) => o !== null)).toHaveLength(1);
    expect(outcomes.filter((o) => o === null)).toHaveLength(1);
  });

  test('a failed delivery keeps the reason and sends it back to held', async () => {
    const { store } = setup();
    const stored = (await store.insert({ ...message, state: 'delivering' }))._unsafeUnwrap();
    const held = (
      await store.transition(stored.id, 'deliveryFailed', 'runner offline')
    )._unsafeUnwrap();
    expect(held).toMatchObject({ state: 'held', failure: 'runner offline' });
    expect((await store.listHeld('user-1', 'b'))._unsafeUnwrap().map((m) => m.id)).toEqual([
      stored.id,
    ]);
  });

  test('a thread id used again by another member does not show the messages held for the first one', async () => {
    const { store } = setup();
    const held = (await store.insert({ ...message, state: 'held' }))._unsafeUnwrap();
    expect((await store.listHeld('user-2', 'b'))._unsafeUnwrap()).toEqual([]);
    expect((await store.listHeld('user-1', 'b'))._unsafeUnwrap()).toHaveLength(1);

    (await store.deleteForReceiver('b'))._unsafeUnwrap();
    expect((await store.get(held.id))._unsafeUnwrap()).toBeNull();
  });

  test('counts what a sender stored in a window', async () => {
    const { store, advance } = setup();
    await store.insert({ ...message, state: 'held' });
    advance(30 * 60_000);
    await store.insert({ ...message, state: 'held' });
    expect((await store.countSentSince('a', '2026-11-30T10:10:00.000Z'))._unsafeUnwrap()).toBe(1);
    expect((await store.countSentSince('a', '2026-11-30T09:00:00.000Z'))._unsafeUnwrap()).toBe(2);
    expect((await store.oldestSentSince('a', '2026-11-30T09:00:00.000Z'))._unsafeUnwrap()).toBe(
      '2026-11-30T10:00:00.000Z',
    );
  });

  test("lists the owner's threads with a held message, each once", async () => {
    const { store } = setup();
    await store.insert({ ...message, state: 'held' });
    await store.insert({ ...message, state: 'held' });
    await store.insert({ ...message, toThreadId: 'c', state: 'delivering' });
    await store.insert({ ...message, ownerId: 'user-2', toThreadId: 'd', state: 'held' });
    expect((await store.heldReceiverIds('user-1'))._unsafeUnwrap()).toEqual(['b']);
    expect((await store.heldReceiverIds('user-2'))._unsafeUnwrap()).toEqual(['d']);
  });
});
