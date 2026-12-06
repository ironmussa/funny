// Regression: coming back to the tab reloaded the thread list of every loaded
// project (about 20 requests per focus). One read of the last changed threads
// replaces it.
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { Thread } from '@funny/shared';
import { okAsync } from 'neverthrow';

import { RECENT_REFRESH_LIMIT, refreshRecentThreads } from '@/data/threads/loaders';
import { getThreadsData } from '@/data/threads/store';
import { buildThread, seedProjectThreads } from '@/data/threads/testing';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

const api = (() => ({ listRecentThreads: vi.fn(), listThreads: vi.fn() }))();
mock.module('@/lib/api', () => ({ api }));

const thread = (id: string, overrides: Partial<Thread> = {}) =>
  buildThread({ id, projectId: 'p1', status: 'running', ...overrides });

const page = (threads: Thread[]) => okAsync({ threads, total: threads.length, hasMore: false });

beforeEach(() => {
  vi.clearAllMocks();
  installTestDataLayer();
  seedProjectThreads({ p1: [thread('t1')], p2: [thread('t2', { projectId: 'p2' })] });
  api.listThreads.mockImplementation(() => page([]));
});
afterEach(() => resetTestDataLayer());

const row = (id: string) => getThreadsData().collection.get(id);

describe('refreshRecentThreads', () => {
  test('updates the changed rows with one request and no list reload', async () => {
    api.listRecentThreads.mockImplementation(() => page([thread('t1', { status: 'completed' })]));

    await refreshRecentThreads();

    expect(api.listRecentThreads).toHaveBeenCalledTimes(1);
    expect(api.listRecentThreads.mock.calls[0]?.[0]).toBe(RECENT_REFRESH_LIMIT);
    expect(row('t1')?.status).toBe('completed');
    expect(row('t2')?.status).toBe('running');
    expect(api.listThreads).not.toHaveBeenCalled();
  });

  test('reloads only the list a thread was created in while away', async () => {
    api.listRecentThreads.mockImplementation(() =>
      page([thread('t-new', { projectId: 'p2' }), thread('t-elsewhere', { projectId: 'p9' })]),
    );

    await refreshRecentThreads();

    expect(api.listThreads).toHaveBeenCalledTimes(1);
    expect(api.listThreads.mock.calls[0]?.[0]).toBe('p2');
  });
});
