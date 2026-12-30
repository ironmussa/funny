import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import type { QueuedMessage } from '@funny/shared';
import type { DomainError } from '@funny/shared/errors';
import { mocked } from '@funny/test-kit';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

mock.module('@/lib/api/threads', () => ({
  threadsApi: {
    listQueue: vi.fn(),
    updateQueuedMessage: vi.fn(),
    cancelQueuedMessage: vi.fn(),
    reorderQueue: vi.fn(),
  },
}));

import { cancelQueuedMessage, editQueuedMessage, reorderQueue } from '@/data/queue/actions';
import {
  applyQueueCount,
  applyQueuePaused,
  applyQueueSummary,
  getQueueStore,
  queueListQuery,
  queueNeedsLoad,
  readQueuedCount,
  readQueueWillRun,
  removeQueuedMessage,
  seedQueueSummary,
} from '@/data/queue/store';
import { threadsApi } from '@/lib/api/threads';

import { deferred, installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

const mockApi = mocked(threadsApi);

const msg = (id: string, content: string, sortOrder = 0): QueuedMessage => ({
  id,
  threadId: 't1',
  content,
  sortOrder,
  createdAt: '',
});

const row = () => getQueueStore().getSynced('t1');

/** Run the composer's list fetch for the row's current rev. */
async function loadList() {
  const { queryFn } = queueListQuery('t1', row()!.rev);
  return queryFn();
}

beforeEach(() => {
  vi.clearAllMocks();
  installTestDataLayer();
});
afterEach(() => resetTestDataLayer());

describe('queue summary', () => {
  test('a new summary needs a list load; the same summary again is a no-op', () => {
    applyQueueSummary('t1', 2, 'first');
    const first = row()!;
    expect(queueNeedsLoad(first)).toBe(true);

    applyQueueSummary('t1', 2, 'first');
    expect(row()).toBe(first);
  });

  test('an empty queue has nothing to load', () => {
    applyQueueSummary('t1', 2, 'first');
    applyQueueSummary('t1', 0, undefined);
    expect(row()).toMatchObject({ count: 0, messages: [] });
    expect(queueNeedsLoad(row())).toBe(false);
  });

  test('a count-only update (send response) keeps the known next message', () => {
    applyQueueSummary('t1', 1, 'first');
    applyQueueCount('t1', 2);
    expect(row()).toMatchObject({ count: 2, next: 'first' });
    expect(readQueuedCount('t1')).toBe(2);
  });

  test('a thread detail does not override a row the session already holds', () => {
    applyQueueSummary('t1', 3, 'from ws');
    seedQueueSummary('t1', 1, 'from a prefetched detail');
    expect(row()).toMatchObject({ count: 3, next: 'from ws' });

    seedQueueSummary('t2', 1, 'first');
    expect(getQueueStore().getSynced('t2')).toMatchObject({ count: 1, next: 'first' });
  });
});

describe('queue list', () => {
  test('a fetched list is recorded and the row is current', async () => {
    applyQueueSummary('t1', 2, 'first');
    mockApi.listQueue.mockReturnValue(okAsync([msg('a', 'first'), msg('b', 'second', 1)]));

    await loadList();

    expect(row()?.messages?.map((m) => m.id)).toEqual(['a', 'b']);
    expect(queueNeedsLoad(row())).toBe(false);
  });

  test('a stale count from a late send response is corrected by the list', async () => {
    // The queued message was dequeued (queue:update count 0) before the send
    // response, still saying queuedCount 1, reached the client.
    applyQueueSummary('t1', 1, 'fase 4');
    applyQueueSummary('t1', 0, undefined);
    applyQueueCount('t1', 1);
    expect(queueNeedsLoad(row())).toBe(true);
    mockApi.listQueue.mockReturnValue(okAsync([]));

    await loadList();

    expect(row()).toMatchObject({ count: 0, messages: [] });
    expect(readQueuedCount('t1')).toBe(0);
    expect(queueNeedsLoad(row())).toBe(false);
  });

  test('a list that returns after the summary moved on is dropped', async () => {
    applyQueueSummary('t1', 1, 'first');
    const response = deferred<QueuedMessage[]>();
    mockApi.listQueue.mockReturnValue(ResultAsync.fromSafePromise(response.promise));

    const pending = loadList();
    // The server dequeued that message and queued another before the list landed.
    applyQueueSummary('t1', 1, 'second');
    response.resolve([msg('a', 'first')]);
    await pending;

    expect(row()).toMatchObject({ count: 1, next: 'second' });
    expect(row()?.messages).toBeUndefined();
    expect(queueNeedsLoad(row())).toBe(true);
  });

  test('a failed fetch rejects and leaves the row to retry', async () => {
    applyQueueSummary('t1', 1, 'first');
    mockApi.listQueue.mockReturnValue(
      errAsync({ type: 'INTERNAL', message: 'down' } satisfies DomainError),
    );

    await expect(loadList()).rejects.toThrow('down');
    expect(queueNeedsLoad(row())).toBe(true);
  });
});

describe('queue edits', () => {
  beforeEach(async () => {
    applyQueueSummary('t1', 2, 'first');
    mockApi.listQueue.mockReturnValue(okAsync([msg('a', 'first'), msg('b', 'second', 1)]));
    await loadList();
  });

  test('a confirmed edit updates the message and the next preview', async () => {
    mockApi.updateQueuedMessage.mockReturnValue(
      okAsync({
        ok: true,
        queuedCount: 1,
        message: { id: 'a', threadId: 't1', content: 'edited', sortOrder: 0, createdAt: '' },
      }),
    );
    await editQueuedMessage('t1', 'a', 'edited');
    expect(row()).toMatchObject({ next: 'edited' });
    expect(row()?.messages?.[0]?.content).toBe('edited');
  });

  test('a confirmed cancel removes the message without a refetch', async () => {
    mockApi.cancelQueuedMessage.mockReturnValue(okAsync({ ok: true, queuedCount: 1 }));
    await cancelQueuedMessage('t1', 'a');
    expect(row()).toMatchObject({ count: 1, next: 'second' });
    expect(row()?.messages?.map((m) => m.id)).toEqual(['b']);
    expect(queueNeedsLoad(row())).toBe(false);
  });

  test('cancelling the last message empties the queue', () => {
    removeQueuedMessage('t1', 'a', 0);
    expect(row()).toMatchObject({ count: 0, messages: [] });
  });

  test('a failed edit leaves the row untouched', async () => {
    const before = row();
    mockApi.updateQueuedMessage.mockReturnValue(
      errAsync({ type: 'INTERNAL', message: 'nope' } satisfies DomainError),
    );
    const result = await editQueuedMessage('t1', 'a', 'edited');
    expect(result.isErr()).toBe(true);
    expect(row()).toBe(before);
  });
});

test('a new session starts without queues', () => {
  applyQueueSummary('t1', 1, 'first');
  installTestDataLayer('user-2');
  expect(row()).toBeUndefined();
});

describe('a paused queue', () => {
  test('holds messages without being work to come, until it empties', () => {
    applyQueueSummary('t1', 1, 'first');
    expect(readQueueWillRun('t1')).toBe(true);

    applyQueuePaused('t1', true);
    expect(readQueueWillRun('t1')).toBe(false);
    // The runner's events do not always say it: the pause stays.
    applyQueueSummary('t1', 2, 'first');
    expect(readQueueWillRun('t1')).toBe(false);

    applyQueueSummary('t1', 0, undefined);
    applyQueueSummary('t1', 1, 'later');
    expect(readQueueWillRun('t1')).toBe(true);
  });

  test('is seeded from the thread detail', () => {
    seedQueueSummary('t2', 1, 'first', true);
    expect(readQueueWillRun('t2')).toBe(false);
  });
});

test('a new order shows at once, and a refused one is read again from the server', async () => {
  applyQueueSummary('t1', 2, 'a');
  mockApi.listQueue.mockReturnValue(okAsync([msg('q1', 'a'), msg('q2', 'b', 1)]));
  await loadList();
  mockApi.reorderQueue.mockReturnValue(
    errAsync({ type: 'INTERNAL', message: 'no' } satisfies DomainError),
  );

  const refused = reorderQueue('t1', ['q2', 'q1']);
  expect(row()!.messages!.map((m) => m.content)).toEqual(['b', 'a']);
  expect((await refused).isErr()).toBe(true);
  expect(queueNeedsLoad(row())).toBe(true);
});
