import { afterEach, beforeEach, expect, mock, test, vi } from 'bun:test';

import { okAsync } from 'neverthrow';

import { buildThread } from '@/data/threads/testing';
import { useThreadStore } from '@/stores/thread-store';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

/** Grid columns that land one after another (`stores/live-landing-queue.ts`). */

const mockApi = { getThread: vi.fn(), getThreadEvents: vi.fn() };
mock.module('@/lib/api', () => ({ api: mockApi }));

const store = () => useThreadStore.getState();

beforeEach(() => {
  installTestDataLayer();
  useThreadStore.setState({ selectedThreadId: null, activeThread: null, threadDataById: {} });
  mockApi.getThread.mockImplementation((id: string) =>
    okAsync({
      ...buildThread({ id, projectId: 'p1', status: 'running' }),
      messages: [],
      hasMore: false,
    }),
  );
  mockApi.getThreadEvents.mockReturnValue(okAsync({ events: [] }));
});
afterEach(() => {
  store().unregisterLiveThread('t1');
  store().unregisterLiveThread('t2');
  resetTestDataLayer();
});

test('a message that arrives while a column waits for its turn is not lost', async () => {
  const first = store().registerLiveThread('t1');
  const second = store().registerLiveThread('t2');
  await first;
  expect(store().threadDataById.t1).toBeDefined();
  expect(store().threadDataById.t2).toBeUndefined();

  store().handleWSMessage('t2', { messageId: 'm-live', role: 'assistant', content: 'live' });
  await second;

  expect(store().threadDataById.t2.messages.map((m) => m.id)).toEqual(['m-live']);
});

test('a column closed while it waits loads nothing', async () => {
  const first = store().registerLiveThread('t1');
  const second = store().registerLiveThread('t2');
  await first;
  store().unregisterLiveThread('t2');
  await second;

  expect(store().threadDataById.t2).toBeUndefined();
});
