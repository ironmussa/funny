import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { ThreadWithMessages } from '@funny/shared';
import { errAsync, okAsync } from 'neverthrow';

import { buildThreadWithMessages } from '@/data/threads/testing';
import {
  resetThreadScrollPositionForTests,
  saveThreadScrollPosition,
} from '@/lib/thread-scroll-position';
import { seenMarkOf } from '@/lib/unseen-messages';
import { saveSeenMark } from '@/stores/thread-seen-store';

import { buildMessage } from '../helpers/builders-stores';

const mockGetThread = vi.fn();
const mockGetThreadMessages = vi.fn();

const mockMetric = vi.fn();
mock.module('@/lib/telemetry', () => ({ metric: mockMetric }));
mock.module('@/lib/api', () => ({
  api: { getThread: mockGetThread, getThreadMessages: mockGetThreadMessages },
}));

const {
  canReuseMessages,
  fetchThreadForOpen,
  forgetThreadSnapshot,
  resetThreadSnapshots,
  RETAINED_SNAPSHOTS,
} = await import('@/lib/thread-snapshot-reuse');

/** Message number `n` of a thread, a minute after the one before it. */
function messageAt(threadId: string, n: number) {
  return buildMessage({
    id: `m${n}`,
    threadId,
    content: `message ${n}`,
    timestamp: new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString(),
    toolCalls: [],
  });
}

/** What `threads.messages` answers after message `after` of a thread with `total`. */
function pageAfter(id: string, after: number, total: number) {
  return {
    messages: Array.from({ length: total - after - 1 }, (_, i) => messageAt(id, after + 1 + i)),
    hasMore: true,
    hasMoreAfter: false,
    total,
    windowStart: after + 1,
  };
}

/** A thread whose newest `count` of `total` messages are loaded. */
function threadWithLast(
  id: string,
  count: number,
  total: number,
  overrides: Partial<ThreadWithMessages> = {},
): ThreadWithMessages {
  return buildThreadWithMessages({
    id,
    status: 'completed',
    messages: Array.from({ length: count }, (_, i) => {
      const n = total - count + i;
      return messageAt(id, n);
    }),
    total,
    windowStart: total - count,
    hasMore: total > count,
    hasMoreAfter: false,
    ...overrides,
  });
}

// The page the "New" line needs (`stores/thread-seen-store`).
describe('fetchThreadForOpen after an absence', () => {
  beforeEach(() => {
    mockGetThread.mockReset();
    mockGetThreadMessages.mockReset();
    resetThreadSnapshots();
    window.localStorage.clear();
    resetThreadScrollPositionForTests();
  });

  const seenUpTo = (n: number) => {
    const mark = seenMarkOf([messageAt('t1', n)]);
    if (mark) saveSeenMark('t1', mark);
  };

  test('loads the thread around the last message the user saw', async () => {
    seenUpTo(40);
    mockGetThread.mockReturnValueOnce(okAsync(threadWithLast('t1', 200, 900)));
    await fetchThreadForOpen('t1', 'data-actor');
    const options = mockGetThread.mock.calls[0][3];
    expect(options.messageAnchorId).toBe('m40');
    // From 0.999 on the server reads it as "at the bottom" and ignores the anchor.
    expect(options.messageProgress).toBeLessThan(0.999);
  });

  test('a position the user left higher up comes first', async () => {
    seenUpTo(40);
    saveThreadScrollPosition('t1', {
      progress: 0.2,
      anchor: { key: 'm7', offsetFromViewportTop: 0 },
    });
    mockGetThread.mockReturnValueOnce(okAsync(threadWithLast('t1', 200, 900)));
    await fetchThreadForOpen('t1', 'data-actor');
    expect(mockGetThread.mock.calls[0][3].messageAnchorId).toBe('m7');
  });

  test('a kept snapshot is still extended, unless the last seen message falls out of it', async () => {
    const open = async (seen: number, total: number) => {
      resetThreadSnapshots();
      mockGetThread.mockReset();
      mockGetThread.mockReturnValueOnce(okAsync(threadWithLast('t1', 200, 300)));
      await fetchThreadForOpen('t1', 'data-actor');
      seenUpTo(seen);
      mockGetThread.mockReturnValueOnce(okAsync(threadWithLast('t1', 1, total)));
      mockGetThreadMessages.mockReturnValueOnce(okAsync(pageAfter('t1', 289, total)));
      mockGetThread.mockReturnValueOnce(okAsync(threadWithLast('t1', 200, total)));
      await fetchThreadForOpen('t1', 'data-actor');
      return mockGetThread.mock.calls.length;
    };
    // The first open and the probe; then those and a full load.
    expect(await open(299, 320)).toBe(2);
    expect(await open(150, 480)).toBe(3);
  });
});

describe('fetchThreadForOpen', () => {
  beforeEach(() => {
    // Not only cleared: an answer a test queued and did not use must not reach the next.
    mockGetThread.mockReset();
    mockGetThreadMessages.mockReset();
    resetThreadSnapshots();
  });

  test('first open loads the full page', async () => {
    mockGetThread.mockReturnValueOnce(okAsync(threadWithLast('t1', 200, 300)));
    const result = await fetchThreadForOpen('t1', 'data-actor');
    expect(result.isOk()).toBe(true);
    expect(mockGetThread).toHaveBeenCalledTimes(1);
    expect(mockGetThread.mock.calls[0][1]).toBe(200);
  });

  test('reopening an unchanged settled thread reuses its messages after a one-message probe', async () => {
    const full = threadWithLast('t1', 200, 300);
    mockGetThread.mockReturnValueOnce(okAsync(full));
    await fetchThreadForOpen('t1', 'data-actor');

    mockGetThread.mockReturnValueOnce(
      okAsync(threadWithLast('t1', 1, 300, { title: 'renamed', hasMore: true })),
    );
    const result = await fetchThreadForOpen('t1', 'live');

    expect(mockGetThread).toHaveBeenCalledTimes(2);
    expect(mockGetThread.mock.calls[1][1]).toBe(1);
    const thread = result._unsafeUnwrap();
    expect(thread.messages).toBe(full.messages);
    expect(thread.windowStart).toBe(100);
    // Fields other than the message window come from the probe.
    expect(thread.title).toBe('renamed');
  });

  /** Opens t1 as `first`, then again when the probe answers `probe`. */
  async function reopen(first: ThreadWithMessages, probe: ThreadWithMessages) {
    mockGetThread.mockReturnValueOnce(okAsync(first));
    await fetchThreadForOpen('t1', 'data-actor');
    mockGetThread.mockReturnValueOnce(okAsync(probe));
    mockGetThread.mockReturnValueOnce(okAsync(threadWithLast('t1', 200, probe.total ?? 0)));
    return (await fetchThreadForOpen('t1', 'data-actor'))._unsafeUnwrap();
  }

  test('a thread that grew reads only its newest messages', async () => {
    mockGetThreadMessages.mockReturnValueOnce(okAsync(pageAfter('t1', 289, 305)));
    const thread = await reopen(
      threadWithLast('t1', 200, 300),
      threadWithLast('t1', 1, 305, { status: 'running', title: 'renamed' }),
    );

    expect(mockGetThread).toHaveBeenCalledTimes(2);
    // After the last message it keeps: the ten newest kept ones are read again.
    expect(mockGetThreadMessages.mock.calls[0].slice(0, 4)).toEqual([
      't1',
      messageAt('t1', 289).timestamp,
      200,
      'after',
    ]);
    // The same window a full load answers with.
    const full = threadWithLast('t1', 200, 305);
    expect(thread.messages).toEqual(full.messages);
    expect(thread.windowStart).toBe(full.windowStart);
    expect(thread.total).toBe(305);
    expect(thread.hasMoreAfter).toBe(false);
    expect(thread.status).toBe('running');
    expect(thread.title).toBe('renamed');
  });

  test('reads again from a tool call that had no output', async () => {
    const first = threadWithLast('t1', 200, 300);
    first.messages[150] = {
      ...first.messages[150],
      toolCalls: [{ id: 'tc', messageId: 'm250', name: 'Task', input: '{}' }],
    };
    const page = pageAfter('t1', 249, 301);
    page.messages[0].toolCalls = [
      { id: 'tc', messageId: 'm250', name: 'Task', input: '{}', output: 'done' },
    ];
    mockGetThreadMessages.mockReturnValueOnce(okAsync(page));
    const thread = await reopen(first, threadWithLast('t1', 1, 301));

    expect(mockGetThread).toHaveBeenCalledTimes(2);
    expect(mockGetThreadMessages.mock.calls[0][1]).toBe(messageAt('t1', 249).timestamp);
    expect(thread.messages.find((m) => m.id === 'm250')?.toolCalls?.[0].output).toBe('done');
  });

  test('a rewound thread that grew again is loaded in full', async () => {
    // Messages 280-299 were deleted and 25 new ones written: 305 in all.
    const page = pageAfter('t1', 289, 305);
    page.messages = Array.from({ length: 25 }, (_, i) => messageAt('t1', 400 + i));
    mockGetThreadMessages.mockReturnValueOnce(okAsync(page));
    await reopen(threadWithLast('t1', 200, 300), threadWithLast('t1', 1, 305));
    expect(mockGetThread.mock.calls[2][1]).toBe(200);
  });

  test('an older message edited since is loaded in full, never shown twice', async () => {
    const page = pageAfter('t1', 289, 305);
    page.messages[page.messages.length - 1] = messageAt('t1', 150);
    mockGetThreadMessages.mockReturnValueOnce(okAsync(page));
    await reopen(threadWithLast('t1', 200, 300), threadWithLast('t1', 1, 305));
    expect(mockGetThread.mock.calls[2][1]).toBe(200);
  });

  test('focusing an unchanged running thread again does not download it', async () => {
    const running = { status: 'waiting', toolCallMark: '4:3:900' } as const;
    const first = threadWithLast('t1', 200, 300, running);
    const thread = await reopen(first, threadWithLast('t1', 1, 300, running));
    expect(mockGetThread).toHaveBeenCalledTimes(2);
    expect(thread.messages).toBe(first.messages);
  });

  describe('a snapshot kept while the thread ran', () => {
    const call = (n: number, output?: string) => ({
      id: `tc${n}`,
      messageId: `m${n}`,
      name: 'Bash',
      input: '{}',
      ...(output !== undefined && { output }),
    });
    const lastLoad = () => mockMetric.mock.calls.at(-1)?.[2].attributes;

    /** Kept running with one answered call on m150; 5 messages later the server's mark is `mark`. */
    async function grow(mark: string | undefined) {
      const first = threadWithLast('t1', 200, 300, { status: 'running', toolCallMark: '1:1:4' });
      first.messages[50] = { ...first.messages[50], toolCalls: [call(150, 'done')] };
      const page = pageAfter('t1', 289, 305);
      page.messages[14].toolCalls = [call(304)];
      mockGetThreadMessages.mockReturnValueOnce(okAsync(page));
      return reopen(first, threadWithLast('t1', 1, 305, { status: 'running', toolCallMark: mark }));
    }

    test('is extended when its tool calls and answers count as the server says', async () => {
      const thread = await grow('2:1:4');
      expect(mockGetThread).toHaveBeenCalledTimes(2);
      expect(thread.messages.map((m) => m.id)).toEqual(
        threadWithLast('t1', 200, 305).messages.map((m) => m.id),
      );
      expect(thread.messages.at(-1)?.toolCalls).toEqual([call(304)]);
      expect(lastLoad()).toEqual({ source: 'data-actor', mode: 'updated' });
    });

    test('is loaded in full when an older message gained a tool call or an answer', async () => {
      for (const mark of ['3:1:4', '2:2:9']) {
        resetThreadSnapshots();
        mockGetThread.mockReset();
        mockGetThreadMessages.mockReset();
        await grow(mark);
        expect(mockGetThread.mock.calls[2][1]).toBe(200);
        expect(lastLoad()).toEqual({
          source: 'data-actor',
          mode: 'changed',
          reason: 'tool-calls',
        });
      }
    });

    test('is loaded in full at once when the server sends no mark', async () => {
      await grow(undefined);
      expect(mockGetThreadMessages).not.toHaveBeenCalled();
      expect(mockGetThread.mock.calls[2][1]).toBe(200);
      expect(lastLoad()).toMatchObject({ mode: 'changed', reason: 'no-mark' });
    });
  });

  test('a thread that grew by more than a page is loaded in full at once', async () => {
    await reopen(threadWithLast('t1', 200, 300), threadWithLast('t1', 1, 600));
    expect(mockGetThreadMessages).not.toHaveBeenCalled();
    expect(mockGetThread.mock.calls[2][1]).toBe(200);
  });

  test('a failed page loads the thread in full', async () => {
    mockGetThreadMessages.mockReturnValueOnce(errAsync({ type: 'INTERNAL', message: 'x' }));
    const thread = await reopen(threadWithLast('t1', 200, 300), threadWithLast('t1', 1, 305));
    expect(mockGetThread.mock.calls[2][1]).toBe(200);
    expect(thread.messages.at(-1)?.id).toBe('m304');
  });

  test('a failed probe is returned and the kept snapshot dropped', async () => {
    mockGetThread.mockReturnValueOnce(okAsync(threadWithLast('t1', 200, 300)));
    await fetchThreadForOpen('t1', 'data-actor');

    mockGetThread.mockReturnValueOnce(errAsync({ type: 'NOT_FOUND', message: 'gone' }));
    expect((await fetchThreadForOpen('t1', 'data-actor')).isErr()).toBe(true);

    mockGetThread.mockReturnValueOnce(okAsync(threadWithLast('t1', 200, 300)));
    await fetchThreadForOpen('t1', 'data-actor');
    expect(mockGetThread.mock.calls[2][1]).toBe(200);
  });

  test('a forgotten thread is loaded in full', async () => {
    mockGetThread.mockReturnValueOnce(okAsync(threadWithLast('t1', 200, 300)));
    await fetchThreadForOpen('t1', 'data-actor');
    forgetThreadSnapshot('t1');

    mockGetThread.mockReturnValueOnce(okAsync(threadWithLast('t1', 200, 300)));
    await fetchThreadForOpen('t1', 'data-actor');
    expect(mockGetThread.mock.calls[1][1]).toBe(200);
  });

  test(`keeps at most ${RETAINED_SNAPSHOTS} snapshots, dropping the least recent`, async () => {
    for (let i = 0; i <= RETAINED_SNAPSHOTS; i++) {
      mockGetThread.mockReturnValueOnce(okAsync(threadWithLast(`t${i}`, 10, 10)));
      await fetchThreadForOpen(`t${i}`, 'data-actor');
    }
    mockGetThread.mockReturnValueOnce(okAsync(threadWithLast('t0', 10, 10)));
    await fetchThreadForOpen('t0', 'data-actor');
    expect(mockGetThread.mock.calls.at(-1)?.[1]).toBe(200);
  });
});

describe('canReuseMessages', () => {
  const kept = threadWithLast('t1', 3, 3);

  test('reuses an unchanged settled thread', () => {
    expect(canReuseMessages(kept, threadWithLast('t1', 1, 3), undefined)).toBe(true);
  });

  test('reuses a running thread whose tool calls did not change', () => {
    const running = { status: 'running', toolCallMark: '4:3:900' } as const;
    expect(
      canReuseMessages({ ...kept, ...running }, threadWithLast('t1', 1, 3, running), undefined),
    ).toBe(true);
  });

  test('notices a tool call added or answered under an older message', () => {
    const before = { ...kept, status: 'running', toolCallMark: '4:3:900' } as const;
    for (const toolCallMark of ['5:3:900', '4:4:950']) {
      const probe = threadWithLast('t1', 1, 3, { status: 'running', toolCallMark });
      expect(canReuseMessages(before, probe, undefined)).toBe(false);
      const ended = threadWithLast('t1', 1, 3, { toolCallMark });
      expect(canReuseMessages(before, ended, undefined)).toBe(false);
    }
  });

  test('without a mark, never reuses a thread that is or was running', () => {
    expect(
      canReuseMessages(kept, threadWithLast('t1', 1, 3, { status: 'running' }), undefined),
    ).toBe(false);
    expect(
      canReuseMessages({ ...kept, status: 'waiting' }, threadWithLast('t1', 1, 3), undefined),
    ).toBe(false);
  });

  test('never reuses a window that stops before the newest message', () => {
    expect(
      canReuseMessages({ ...kept, hasMoreAfter: true }, threadWithLast('t1', 1, 3), undefined),
    ).toBe(false);
  });

  test('needs the scroll anchor inside the kept window', () => {
    expect(canReuseMessages(kept, threadWithLast('t1', 1, 3), 'm1')).toBe(true);
    expect(canReuseMessages(kept, threadWithLast('t1', 1, 3), 'm-elsewhere')).toBe(false);
  });

  test('notices an edited last message', () => {
    const probe = threadWithLast('t1', 1, 3);
    probe.messages[0] = { ...probe.messages[0], content: 'edited draft' };
    expect(canReuseMessages(kept, probe, undefined)).toBe(false);
  });

  test('notices a changed tool call on the last message', () => {
    const probe = threadWithLast('t1', 1, 3);
    probe.messages[0] = {
      ...probe.messages[0],
      toolCalls: [{ id: 'tc', messageId: 'm2', name: 'Bash', input: '{}', output: 'done' }],
    };
    expect(canReuseMessages(kept, probe, undefined)).toBe(false);
  });
});
