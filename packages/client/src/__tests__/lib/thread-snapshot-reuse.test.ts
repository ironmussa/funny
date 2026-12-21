import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { ThreadWithMessages } from '@funny/shared';
import { errAsync, okAsync } from 'neverthrow';

import { buildThreadWithMessages } from '@/data/threads/testing';

import { buildMessage } from '../helpers/builders-stores';

const { mockGetThread } = (() => ({ mockGetThread: vi.fn() }))();

mock.module('@/lib/api', () => ({ api: { getThread: mockGetThread } }));

const {
  canReuseMessages,
  fetchThreadForOpen,
  forgetThreadSnapshot,
  resetThreadSnapshots,
  RETAINED_SNAPSHOTS,
} = await import('@/lib/thread-snapshot-reuse');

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
      return buildMessage({ id: `m${n}`, threadId: id, content: `message ${n}`, toolCalls: [] });
    }),
    total,
    windowStart: total - count,
    hasMore: total > count,
    hasMoreAfter: false,
    ...overrides,
  });
}

describe('fetchThreadForOpen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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

  test('a thread with a new message is loaded in full again', async () => {
    mockGetThread.mockReturnValueOnce(okAsync(threadWithLast('t1', 200, 300)));
    await fetchThreadForOpen('t1', 'data-actor');

    mockGetThread.mockReturnValueOnce(okAsync(threadWithLast('t1', 1, 301)));
    mockGetThread.mockReturnValueOnce(okAsync(threadWithLast('t1', 200, 301)));
    const result = await fetchThreadForOpen('t1', 'data-actor');

    expect(mockGetThread).toHaveBeenCalledTimes(3);
    expect(mockGetThread.mock.calls[2][1]).toBe(200);
    expect(result._unsafeUnwrap().messages.at(-1)?.id).toBe('m300');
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

  test('never reuses a thread that is or was running', () => {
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

  test('notices a changed tool call on the last message', () => {
    const probe = threadWithLast('t1', 1, 3);
    probe.messages[0] = {
      ...probe.messages[0],
      toolCalls: [{ id: 'tc', messageId: 'm2', name: 'Bash', input: '{}', output: 'done' }],
    };
    expect(canReuseMessages(kept, probe, undefined)).toBe(false);
  });
});
