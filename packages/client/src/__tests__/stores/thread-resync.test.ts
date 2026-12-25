import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { Thread } from '@funny/shared';
import { waitFor } from '@testing-library/react';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { buildThread } from '@/data/threads/testing';
import { openThreads } from '@/hooks/open-threads-announcer';
import { setThreadRoute } from '@/lib/thread-focus';
import { useThreadStore } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';

import { deferred, installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

/** What a grid of columns refetches after a gap in the realtime stream. */

const mockApi = { getThread: vi.fn(), getThreadEvents: vi.fn() };
mock.module('@/lib/api', () => ({ api: mockApi }));

const store = () => useThreadStore.getState();
const asked = () => mockApi.getThread.mock.calls.map(([id]) => id);

const COLUMNS = ['a', 'b', 'c', 'd', 'far'];

function detail(id: string, messageIds: string[] = []) {
  const thread: Thread = buildThread({ id, projectId: 'p1', status: 'running' });
  const messages = messageIds.map((messageId) => ({
    id: messageId,
    threadId: id,
    role: 'assistant' as const,
    content: messageId,
    timestamp: '2026-01-01T00:00:00.000Z',
  }));
  return { ...thread, messages, hasMore: false };
}

/** Loads the columns and shows them: `far` is scrolled out of view, `c` is selected. */
async function openGrid() {
  await Promise.all(COLUMNS.map((id) => store().registerLiveThread(id)));
  const cells = COLUMNS.map((id) => {
    const offscreen = id === 'far' ? 'data-offscreen' : '';
    return `<div data-grid-column ${offscreen}><div data-grid-thread="${id}"></div></div>`;
  });
  document.body.innerHTML = cells.join('');
  setThreadRoute({ threadId: null, grid: true });
  useUIStore.setState({ gridSelectedThreadId: 'c' });
  mockApi.getThread.mockClear();
}

beforeEach(() => {
  installTestDataLayer();
  useThreadStore.setState({ selectedThreadId: null, activeThread: null, threadDataById: {} });
  mockApi.getThread.mockReset();
  mockApi.getThread.mockImplementation((id: string) => okAsync(detail(id)));
  mockApi.getThreadEvents.mockReturnValue(okAsync({ events: [] }));
});

afterEach(() => {
  COLUMNS.forEach((id) => store().unregisterLiveThread(id));
  document.body.innerHTML = '';
  setThreadRoute({ threadId: null, grid: false });
  useUIStore.setState({ gridSelectedThreadId: null });
  resetTestDataLayer();
});

describe('after a reconnect', () => {
  // Regression: only the last visited thread was refetched, so every column of
  // the grid kept the gap left by the messages it missed.
  test('every visible column recovers its missed messages, the focused one first', async () => {
    await openGrid();
    mockApi.getThread.mockImplementation((id: string) => okAsync(detail(id, [`missed-${id}`])));

    await store().resyncLoadedThreads();

    expect(asked()).toEqual(['c', 'a', 'b', 'd']);
    for (const id of ['a', 'b', 'c', 'd']) {
      expect(store().threadDataById[id].messages.map((m) => m.id)).toEqual([`missed-${id}`]);
    }
  });

  test('at most three threads are asked for at once', async () => {
    await openGrid();
    const answers = new Map(COLUMNS.map((id) => [id, deferred<ReturnType<typeof detail>>()]));
    mockApi.getThread.mockImplementation((id: string) =>
      ResultAsync.fromSafePromise(answers.get(id)!.promise),
    );

    const resync = store().resyncLoadedThreads();
    await waitFor(() => expect(asked()).toEqual(['c', 'a', 'b']));

    answers.forEach((answer, id) => answer.resolve(detail(id)));
    await resync;
    expect(asked()).toEqual(['c', 'a', 'b', 'd']);
  });

  test('a column out of view is refetched once, when it comes back', async () => {
    await openGrid();
    await store().resyncLoadedThreads();
    mockApi.getThread.mockClear();

    await store().refreshIfStale('far');
    await store().refreshIfStale('far');
    await store().refreshIfStale('a');

    expect(asked()).toEqual(['far']);
  });

  test('a refetch that fails is tried again when the column comes back', async () => {
    await openGrid();
    mockApi.getThread.mockImplementation(() => errAsync({ type: 'INTERNAL', message: 'down' }));
    await store().resyncThread('a');
    mockApi.getThread.mockClear();
    mockApi.getThread.mockImplementation((id: string) => okAsync(detail(id)));

    await store().refreshIfStale('a');
    expect(asked()).toEqual(['a']);
  });
});

describe('the threads announced as open', () => {
  const openIds = () => openThreads(store()).map((thread) => thread.id);

  test('are every mounted column, out of view included', async () => {
    await openGrid();
    expect(openIds()).toEqual(COLUMNS);
  });

  test('are only the focused one outside the grid, never the last visited', () => {
    useThreadStore.setState({
      selectedThreadId: 'last',
      threadDataById: { last: detail('last'), url: detail('url') },
    });
    setThreadRoute({ threadId: 'url', grid: false });
    expect(openIds()).toEqual(['url']);
    setThreadRoute({ threadId: null, grid: false });
    expect(openIds()).toEqual([]);
  });

  test('leave out a thread the server has not created yet', () => {
    store().seedCreatedThread({
      id: 'new',
      projectId: 'p1',
      userId: 'user-1',
      title: 'Go',
      prompt: 'Go',
      mode: 'local',
      provider: 'claude',
      model: 'opus',
      permissionMode: 'autoEdit',
    });
    expect(openIds()).toEqual([]);
    store().discardCreatedThread('new');
  });
});
