/**
 * Delivering thread-to-thread messages (openspec thread-to-thread-messages):
 * as the owner on the receiver's runner, held again when that runner is not
 * reached, failed when the receiver is gone; one activity per message, and
 * events to the owner only.
 */
import { describe, expect, test } from 'bun:test';

import type { ThreadMessageOutcome } from '@funny/shared/contracts/thread-messages';
import { err, ok, type Result } from 'neverthrow';

import { threads } from '../../../db/schema.js';
import type { BrowserEvent } from '../../../services/runner-ports.js';
import type { FollowUpError } from '../../../services/thread-follow-ups.js';
import {
  createThreadMessageDelivery,
  type ThreadMessageActivities,
} from '../../../services/thread-messages/thread-message-delivery.js';
import {
  createThreadMessageStore,
  type ThreadMessageRecord,
} from '../../../services/thread-messages/thread-message-store.js';
import { createTestDb, seedProject, seedThread } from '../../helpers/test-db.js';

type Post = { ownerId: string; threadId: string; body: unknown };

type Answer = Result<ThreadMessageOutcome | null, FollowUpError>;

function setup(answer: () => Answer | Promise<Answer>) {
  const { db } = createTestDb();
  seedProject(db, { id: 'p1', userId: 'owner' });
  seedThread(db, { id: 'a', projectId: 'p1', userId: 'owner', title: 'Sender' });
  seedThread(db, { id: 'b', projectId: 'p1', userId: 'owner', title: 'Receiver' });
  let n = 0;
  const store = createThreadMessageStore(db, { newId: () => `m${++n}`, now: () => new Date() });
  const posts: Post[] = [];
  const events: Array<{ userId: string; event: BrowserEvent }> = [];
  const log: string[] = [];
  const activities: ThreadMessageActivities = {
    begin: async (spec) => {
      log.push(`begin ${spec.title}`);
      return 'act1';
    },
    step: async (_id, label) => void log.push(`step ${label}`),
    succeed: async (_id, step) => void log.push(`succeed ${step}`),
    fail: async (_id, error) => void log.push(`fail ${error}`),
  };
  const delivery = createThreadMessageDelivery({
    db,
    store,
    activities,
    postFollowUp: async (ownerId, threadId, body) => {
      posts.push({ ownerId, threadId, body });
      return answer();
    },
    toUser: (userId, event) => events.push({ userId, event }),
    confirmMs: 50,
  });
  const message = async (state: 'held' | 'delivering'): Promise<ThreadMessageRecord> =>
    (
      await store.insert({
        ownerId: 'owner',
        fromThreadId: 'a',
        toThreadId: 'b',
        content: 'fix it',
        chainDepth: 1,
        state,
      })
    )._unsafeUnwrap();
  return { db, store, delivery, posts, events, log, message };
}

describe('thread message delivery', () => {
  test('a held message is shown to the owner and its activity says held', async () => {
    const { delivery, events, log, message, posts } = setup(() => ok(null));
    const { record } = (await delivery.accepted(await message('held')))._unsafeUnwrap();
    expect(record.activityId).toBe('act1');
    expect(posts).toHaveLength(0);
    expect(events).toEqual([
      {
        userId: 'owner',
        event: expect.objectContaining({ type: 'thread:message_held', threadId: 'b' }),
      },
    ]);
    expect(log).toEqual(['begin Message from “Sender” to “Receiver”', 'step Held for the owner']);
  });

  test('sending a held message delivers it as the owner, attributed to the sender', async () => {
    const { delivery, posts, events, log, message } = setup(() => ok(null));
    const { record: held } = (await delivery.accepted(await message('held')))._unsafeUnwrap();
    const sent = (await delivery.release('owner', 'b', held.id))._unsafeUnwrap();
    expect(sent.state).toBe('delivered');
    expect(posts).toEqual([
      {
        ownerId: 'owner',
        threadId: 'b',
        body: {
          content: 'fix it',
          threadMessage: {
            id: held.id,
            fromThreadId: 'a',
            fromTitle: 'Sender',
            chainDepth: 1,
            mode: 'queue',
          },
        },
      },
    ]);
    expect(events.at(-1)?.event).toMatchObject({
      type: 'thread:message_decided',
      data: { messageId: held.id, state: 'delivered' },
    });
    expect(log.at(-1)).toBe('succeed Delivered');
  });

  test('sent from two tabs: delivered once, the second is told it was already sent', async () => {
    const { delivery, posts, message } = setup(() => ok(null));
    const { record: held } = (await delivery.accepted(await message('held')))._unsafeUnwrap();
    const [first, second] = await Promise.all([
      delivery.release('owner', 'b', held.id),
      delivery.release('owner', 'b', held.id),
    ]);
    const outcomes = [first, second];
    expect(outcomes.filter((r) => r.isOk())).toHaveLength(1);
    const refused = outcomes.find((r) => r.isErr())?._unsafeUnwrapErr();
    expect(refused?.message).toContain('already sent');
    expect(posts).toHaveLength(1);
  });

  test('an offline runner leaves the message held with the reason, and nothing else is tried', async () => {
    const { delivery, store, posts, events, log, message } = setup(() =>
      err({ message: "the thread's runner is unavailable (runner-offline)", answered: false }),
    );
    const { record } = (await delivery.accepted(await message('delivering')))._unsafeUnwrap();
    // The sender is told at once that it is held, and why.
    expect(record).toMatchObject({
      state: 'held',
      failure: expect.stringContaining('runner-offline'),
    });
    const now = (await store.get(record.id))._unsafeUnwrap();
    expect(now?.state).toBe('held');
    expect(now?.failure).toContain('runner-offline');
    expect(posts).toHaveLength(1);
    expect(events.at(-1)?.event.type).toBe('thread:message_held');
    expect(log.at(-1)).toContain('step Held: Not delivered');
  });

  // openspec thread-message-steer
  test('a direct message goes in its mode, and its sender is told what it did', async () => {
    const { delivery, posts, log, message } = setup(() => ok({ kind: 'steered' }));
    const sent = (await delivery.accepted(await message('delivering'), 'steer'))._unsafeUnwrap();
    expect(sent).toMatchObject({ record: { state: 'delivered' }, outcome: { kind: 'steered' } });
    expect(posts[0]?.body).toMatchObject({ threadMessage: { mode: 'steer' } });
    expect(log.at(-1)).toBe('succeed Delivered: redirected the running turn');
  });

  test('a message the owner sends later waits its turn, whatever its sender asked', async () => {
    const { delivery, posts, message } = setup(() => ok({ kind: 'queued', reason: 'turn' }));
    const { record } = (
      await delivery.accepted(await message('held'), 'interrupt')
    )._unsafeUnwrap();
    expect(posts).toHaveLength(0);
    (await delivery.release('owner', 'b', record.id))._unsafeUnwrap();
    expect(posts[0]?.body).toMatchObject({ threadMessage: { mode: 'queue' } });
  });

  test('a slow delivery is not confirmed to the sender, and still ends', async () => {
    const answer = Promise.withResolvers<Answer>();
    const { delivery, store, message } = setup(() => answer.promise);
    const sent = (await delivery.accepted(await message('delivering')))._unsafeUnwrap();
    expect(sent).toMatchObject({ record: { state: 'delivering' }, outcome: null });
    answer.resolve(ok({ kind: 'started' }));
    await Bun.sleep(20);
    expect((await store.get(sent.record.id))._unsafeUnwrap()?.state).toBe('delivered');
  });

  test('a receiver archived before delivery fails the message and its activity', async () => {
    const { db, delivery, posts, log, message, store } = setup(() => ok(null));
    const { record: held } = (await delivery.accepted(await message('held')))._unsafeUnwrap();
    db.update(threads).set({ archived: 1 }).run();
    (await delivery.release('owner', 'b', held.id))._unsafeUnwrap();
    expect((await store.get(held.id))._unsafeUnwrap()?.state).toBe('failed');
    expect(posts).toHaveLength(0);
    expect(log.at(-1)).toContain('fail The receiving thread was deleted or archived');
  });

  test('a discarded message is never delivered, and its activity says so', async () => {
    const { delivery, posts, log, message } = setup(() => ok(null));
    const { record: held } = (await delivery.accepted(await message('held')))._unsafeUnwrap();
    expect((await delivery.discard('owner', 'b', held.id))._unsafeUnwrap().state).toBe('discarded');
    expect((await delivery.release('owner', 'b', held.id))._unsafeUnwrapErr().message).toContain(
      'already discarded',
    );
    expect(posts).toHaveLength(0);
    expect(log.at(-1)).toBe('succeed Discarded by the owner');
  });

  test("another thread's or user's message is not found", async () => {
    const { delivery, message } = setup(() => ok(null));
    const { record: held } = (await delivery.accepted(await message('held')))._unsafeUnwrap();
    expect((await delivery.release('owner', 'a', held.id))._unsafeUnwrapErr().kind).toBe(
      'not-found',
    );
    expect((await delivery.discard('intruder', 'b', held.id))._unsafeUnwrapErr().kind).toBe(
      'not-found',
    );
  });

  test('lists the held messages with their senders, and switches direct messages', async () => {
    const { db, delivery, message } = setup(() => ok(null));
    await delivery.accepted(await message('held'));
    const held = (await delivery.listHeld('owner', 'b'))._unsafeUnwrap();
    expect(held.map((m) => [m.fromTitle, m.state])).toEqual([['Sender', 'held']]);
    (await delivery.setDirect('b', true))._unsafeUnwrap();
    const row = db
      .select()
      .from(threads)
      .all()
      .find((t) => t.id === 'b');
    expect(row?.acceptsThreadMessages).toBe(1);
  });
});
