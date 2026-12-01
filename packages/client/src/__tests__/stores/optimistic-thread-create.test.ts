import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { Thread } from '@funny/shared';
import { okAsync } from 'neverthrow';

import { readThreadIndex } from '@/data/threads/read';
import { getThreadsData } from '@/data/threads/store';
import { buildThread } from '@/data/threads/testing';
import { isUnconfirmedThread } from '@/lib/thread-variant';
import type { OptimisticThreadSeed } from '@/stores/optimistic-thread';
import { useThreadStore } from '@/stores/thread-store';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

/**
 * openspec `optimistic-thread-create`: the thread a grid cell shows from the
 * send onwards, under the id the client chose.
 */

const mockApi = (() => ({
  listThreads: vi.fn(),
  getThread: vi.fn(),
  getThreadEvents: vi.fn(),
}))();
mock.module('@/lib/api', () => ({ api: mockApi }));

const ID = 'V1StGXR8_Z5jdHi6B-myT';

function thread(id: string, overrides: Partial<Thread> = {}): Thread {
  return buildThread({
    id,
    projectId: 'p1',
    title: id,
    mode: 'local',
    status: 'idle',
    stage: 'backlog',
    cost: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  });
}

const seed: OptimisticThreadSeed = {
  id: ID,
  projectId: 'p1',
  userId: 'user-1',
  title: 'Fix the login bug',
  prompt: 'Fix the login bug',
  mode: 'worktree',
  provider: 'claude',
  model: 'opus',
  permissionMode: 'autoEdit',
};

const store = () => useThreadStore.getState();

beforeEach(async () => {
  vi.clearAllMocks();
  installTestDataLayer();
  useThreadStore.setState({ selectedThreadId: null, activeThread: null, threadDataById: {} });
  mockApi.listThreads.mockReturnValue(okAsync({ threads: [thread('t1')], total: 1 }));
  await store().loadThreadsForProject('p1');
});
afterEach(() => {
  store().discardCreatedThread(ID);
  resetTestDataLayer();
});

describe('seedCreatedThread', () => {
  test('shows the row first in its project list and an unconfirmed payload with the prompt', () => {
    store().seedCreatedThread(seed);

    expect(readThreadIndex().threadIdsByProject.p1).toEqual([ID, 't1']);
    expect(getThreadsData().readThread(ID)).toMatchObject({
      title: 'Fix the login bug',
      status: 'pending',
      mode: 'worktree',
    });
    const payload = store().threadDataById[ID];
    expect(isUnconfirmedThread(payload)).toBe(true);
    expect(payload.messages).toHaveLength(1);
    expect(payload.messages[0]).toMatchObject({ role: 'user', content: 'Fix the login bug' });
  });

  test('a column registering the seeded thread does not fetch it', async () => {
    store().seedCreatedThread(seed);
    await store().registerLiveThread(ID);
    expect(mockApi.getThread).not.toHaveBeenCalled();
    store().unregisterLiveThread(ID);
  });

  test('agent output that arrives before the create answers lands in the thread', () => {
    store().seedCreatedThread(seed);
    store().handleWSMessage(ID, { messageId: 'a1', role: 'assistant', content: 'On it' });
    const messages = store().threadDataById[ID].messages;
    expect(messages.map((m) => m.content)).toContain('On it');
  });
});

describe('confirmCreatedThread', () => {
  test("the server's row and payload replace the optimistic ones and clear the flag", async () => {
    store().seedCreatedThread(seed);
    await store().registerLiveThread(ID); // the cell's column
    const server = thread(ID, {
      title: 'Fix the login bug',
      status: 'running',
      branch: 'b-V1StGX',
    });
    mockApi.getThread.mockReturnValue(
      okAsync({
        ...server,
        messages: [
          { id: 'm1', threadId: ID, role: 'user', content: 'Fix the login bug', timestamp: 'x' },
        ],
      }),
    );
    mockApi.getThreadEvents.mockReturnValue(okAsync({ events: [] }));

    await store().confirmCreatedThread(server);

    expect(getThreadsData().readThread(ID)?.branch).toBe('b-V1StGX');
    const payload = store().threadDataById[ID];
    expect(isUnconfirmedThread(payload)).toBe(false);
    expect(payload.messages.map((m) => m.id)).toEqual(['m1']);
    store().unregisterLiveThread(ID);
  });

  test('with no column left, the payload is released once confirmed', async () => {
    store().seedCreatedThread(seed);
    mockApi.getThread.mockReturnValue(okAsync({ ...thread(ID), messages: [] }));
    mockApi.getThreadEvents.mockReturnValue(okAsync({ events: [] }));
    await store().confirmCreatedThread(thread(ID));
    expect(store().threadDataById[ID]).toBeUndefined();
    expect(getThreadsData().readThread(ID)).toBeDefined();
  });
});

describe('discardCreatedThread', () => {
  test('removes the thread from every list and store', async () => {
    store().seedCreatedThread(seed);
    await store().registerLiveThread(ID);
    store().discardCreatedThread(ID);

    expect(readThreadIndex().threadIdsByProject.p1).toEqual(['t1']);
    expect(getThreadsData().readThread(ID)).toBeUndefined();
    expect(store().threadDataById[ID]).toBeUndefined();
    // The column unmounting afterwards does not throw or resurrect it.
    store().unregisterLiveThread(ID);
    expect(store().threadDataById[ID]).toBeUndefined();
  });
});

describe('isUnconfirmedThread', () => {
  test('only a payload flagged optimistic is unconfirmed', () => {
    expect(isUnconfirmedThread({ optimistic: true })).toBe(true);
    expect(isUnconfirmedThread(thread('t1'))).toBe(false);
    expect(isUnconfirmedThread(null)).toBe(false);
    expect(isUnconfirmedThread(undefined)).toBe(false);
  });
});
