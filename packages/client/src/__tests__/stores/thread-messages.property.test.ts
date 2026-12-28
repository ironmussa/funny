/**
 * The loaded conversation, put together from pages, resyncs and the bubbles of
 * messages just sent: in any split, each message shows once and in order.
 */
import { describe, expect, test } from 'bun:test';

import * as fc from 'fast-check';

import {
  appendNewerMessages,
  mergeMessagesById,
  prependOlderMessages,
  trimWindowHead,
  trimWindowTail,
  type LocalMessage,
} from '@/stores/thread-store-messages';
import type { ThreadWithMessages } from '@/stores/thread-types';

const message = (id: string, second: number, more: Partial<LocalMessage> = {}): LocalMessage => ({
  id,
  threadId: 't1',
  role: 'assistant',
  content: id,
  timestamp: new Date(second * 1000).toISOString(),
  ...more,
});
/** A stored conversation: one message a second, a user's every third. */
const conversation = fc
  .integer({ min: 1, max: 30 })
  .map((length) =>
    Array.from({ length }, (_, i) =>
      message(`m${i}`, i, { role: i % 3 === 0 ? 'user' : 'assistant' }),
    ),
  );
/** A conversation with three cuts in order. */
const cutConversation = conversation.chain((all) =>
  fc
    .tuple(...[0, 1, 2].map(() => fc.nat(all.length)))
    .map((cuts) => ({ all, cuts: cuts.sort((a, b) => a - b) })),
);
const loaded = (messages: LocalMessage[]): ThreadWithMessages =>
  // SAFETY: the functions under test read only the message window's fields.
  ({ id: 't1', messages }) as ThreadWithMessages;
const ids = (messages: readonly LocalMessage[]) => messages.map((m) => m.id);

describe('the loaded conversation', () => {
  test('a resync that overlaps what is loaded gives every message once, in order', () => {
    fc.assert(
      fc.property(cutConversation, ({ all, cuts: [from, overlap, to] }) => {
        // Loaded: up to `to`. Fresh: the latest page, from somewhere inside it.
        const local = all.slice(from, to);
        const fresh = all.slice(overlap);
        expect(ids(mergeMessagesById(local, fresh))).toEqual(ids(all.slice(from)));
        expect(ids(mergeMessagesById(all.slice(from), fresh))).toEqual(ids(all.slice(from)));
      }),
    );
  });

  test('an older page that overlaps adds only what is new, and counts it', () => {
    fc.assert(
      fc.property(cutConversation, ({ all, cuts: [from, overlap, to] }) => {
        const merged = prependOlderMessages(
          loaded(all.slice(overlap)),
          all.slice(from, to),
          undefined,
        );
        const older = all.slice(from, Math.min(to, overlap));
        expect(merged.added).toBe(older.length);
        expect(ids(merged.messages)).toEqual(ids([...older, ...all.slice(overlap)]));
      }),
    );
  });

  test('trimming either end keeps the cap and says that the rest can be loaded', () => {
    fc.assert(
      fc.property(conversation, fc.integer({ min: 1, max: 35 }), fc.nat(9), (all, cap, start) => {
        const dropped = Math.max(0, all.length - cap);
        const head = trimWindowHead({ hasMore: false, windowStart: start }, all, cap);
        expect(ids(head.messages)).toEqual(ids(all.slice(dropped)));
        expect(head.windowStart).toBe(start + dropped);
        expect(head.hasMore).toBe(dropped > 0);
        // The prompt of the turn the window now starts in.
        expect(head.leadingUserMessage?.id).toBe(
          all.slice(0, dropped).findLast((m) => m.role === 'user')?.id,
        );
        const tail = trimWindowTail({ hasMoreAfter: false }, all, cap);
        expect(ids(tail.messages)).toEqual(ids(all.slice(0, cap)));
        expect(tail.hasMoreAfter).toBe(dropped > 0);
      }),
    );
  });
});

describe('a message just sent', () => {
  const bubble = (n: number, content: string) =>
    message(`optimistic-${n}`, 100 + n, { role: 'user', content });
  const stored = (n: number, content: string) =>
    message(`stored-${n}`, 110 + n, { role: 'user', content });

  test('stored copies take the place of their bubbles, the same text sent again included', () => {
    const texts = fc.array(fc.constantFrom('yes', 'go on', 'no'), { minLength: 1, maxLength: 5 });
    fc.assert(
      fc.property(conversation, texts, fc.nat(5), (all, sent, storedCount) => {
        const known = sent.slice(0, storedCount);
        const window = loaded([...all, ...sent.map((text, n) => bubble(n, text))]);
        const { messages } = appendNewerMessages(
          window,
          known.map((text, n) => stored(n, text)),
        );
        expect(messages.map((m) => m.content)).toEqual([...all.map((m) => m.content), ...sent]);
        expect(messages.filter((m) => m.id.startsWith('stored-'))).toHaveLength(known.length);
        // The same page again changes nothing.
        const again = appendNewerMessages(
          loaded(messages),
          known.map((text, n) => stored(n, text)),
        );
        expect(ids(again.messages)).toEqual(ids(messages));
      }),
    );
  });

  test('a resync replaces as many bubbles as it brings new copies, the oldest first', () => {
    const earlier = message('m0', 1, { role: 'user', content: 'yes' });
    const merged = mergeMessagesById(
      [earlier, bubble(0, 'yes'), bubble(1, 'yes'), bubble(2, 'no')],
      [earlier, message('m1', 50, { role: 'user', content: 'yes' })],
    );
    expect(ids(merged)).toEqual(['m0', 'm1', 'optimistic-1', 'optimistic-2']);
  });

  test('a resync before it is stored keeps it, though the text was sent before', () => {
    const earlier = message('m0', 1, { role: 'user', content: 'continue' });
    const reply = message('m1', 2);
    const merged = mergeMessagesById([earlier, reply, bubble(0, 'continue')], [earlier, reply]);
    expect(ids(merged)).toEqual(['m0', 'm1', 'optimistic-0']);
  });
});
