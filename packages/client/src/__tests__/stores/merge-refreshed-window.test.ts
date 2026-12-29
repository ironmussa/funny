import { describe, expect, test } from 'bun:test';

import { mergeRefreshedWindow, type LocalMessage } from '@/stores/thread-store-messages';

const TOTAL = 20;
const history: LocalMessage[] = Array.from({ length: TOTAL }, (_, i) => ({
  id: `m${i}`,
  threadId: 't1',
  role: 'assistant',
  content: `reply ${i}`,
  timestamp: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
}));

/** The messages `from` (included) to `to` (excluded) of the history, as the server answers them. */
const fetched = (from: number, to: number) => ({
  messages: history.slice(from, to),
  hasMore: from > 0,
  hasMoreAfter: to < TOTAL,
  windowStart: from,
  total: TOTAL,
});

/** A loaded thread; it believes it ends at the newest message unless told otherwise. */
const loaded = (from: number, to: number, hasMoreAfter = false) => ({
  ...fetched(from, to),
  hasMoreAfter,
});

const refresh = (current: ReturnType<typeof loaded>, fresh: ReturnType<typeof fetched>) => {
  const { messages, hasMore, hasMoreAfter, windowStart } = mergeRefreshedWindow(current, fresh);
  const first = history.findIndex((m) => m.id === messages[0].id);
  // One range without holes, whatever was merged.
  expect(messages).toEqual(history.slice(first, first + messages.length));
  return { from: first, to: first + messages.length, hasMore, hasMoreAfter, windowStart };
};

describe('mergeRefreshedWindow', () => {
  test('a fetched window that ends early says more messages follow', () => {
    expect(refresh(loaded(2, 6), fetched(4, 10))).toEqual({
      from: 2,
      to: 10,
      hasMore: true,
      hasMoreAfter: true,
      windowStart: 2,
    });
  });

  test('loaded messages that reach the newest one stay', () => {
    expect(refresh(loaded(0, 20), fetched(4, 10))).toMatchObject({
      from: 0,
      to: 20,
      hasMore: false,
      hasMoreAfter: false,
    });
  });

  test('live messages after a missed range are left to paging', () => {
    const current = {
      ...loaded(0, 8),
      messages: [...history.slice(0, 8), ...history.slice(18)],
    };
    expect(refresh(current, fetched(2, 6))).toMatchObject({ from: 0, to: 6, hasMoreAfter: true });
  });

  test('a window paged back by the user keeps its newer messages and its flag', () => {
    expect(refresh(loaded(0, 12, true), fetched(2, 6))).toMatchObject({
      from: 0,
      to: 12,
      hasMoreAfter: true,
    });
  });

  test('more than a page missed: the newest page replaces the loaded one', () => {
    expect(refresh(loaded(0, 5), fetched(12, 20))).toEqual({
      from: 12,
      to: 20,
      hasMore: true,
      hasMoreAfter: false,
      windowStart: 12,
    });
  });

  test('an empty answer changes nothing', () => {
    expect(refresh(loaded(3, 8), { ...fetched(0, 0), hasMoreAfter: false })).toMatchObject({
      from: 3,
      to: 8,
    });
  });

  test('a message being sent stays when newer ones are left to paging', () => {
    const sending: LocalMessage = {
      ...history[19],
      id: 'optimistic-1',
      role: 'user',
      content: 'go on',
    };
    const current = { ...loaded(0, 5), messages: [...history.slice(0, 5), sending] };
    const { messages, hasMoreAfter } = mergeRefreshedWindow(current, fetched(0, 10));
    expect(messages.at(-1)?.id).toBe('optimistic-1');
    expect(hasMoreAfter).toBe(true);
  });
});
