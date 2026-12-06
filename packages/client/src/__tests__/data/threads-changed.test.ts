// Regression: coming back to the tab reloaded the thread list of every loaded
// project (about 20 requests per focus). One read of what changed replaces it.
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { Thread } from '@funny/shared';
import { errAsync, okAsync } from 'neverthrow';

import { refreshChangedThreads } from '@/data/threads/loaders';
import { getThreadsData } from '@/data/threads/store';
import { buildThread, seedProjectThreads } from '@/data/threads/testing';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

const api = (() => ({ listChangedThreads: vi.fn(), listThreads: vi.fn() }))();
mock.module('@/lib/api', () => ({ api }));

const thread = (id: string, overrides: Partial<Thread> = {}) =>
  buildThread({ id, projectId: 'p1', status: 'running', ...overrides });

const page = (threads: Thread[], hasMore = false) =>
  okAsync({ threads, total: threads.length, hasMore });

beforeEach(() => {
  vi.clearAllMocks();
  installTestDataLayer();
  seedProjectThreads({ p1: [thread('t1')], p2: [thread('t2', { projectId: 'p2' })] });
  api.listThreads.mockImplementation(() => page([]));
});
afterEach(() => resetTestDataLayer());

const row = (id: string) => getThreadsData().collection.get(id);

describe('refreshChangedThreads', () => {
  test('updates the changed rows with one request and no list reload', async () => {
    api.listChangedThreads.mockImplementation(() => page([thread('t1', { status: 'completed' })]));

    expect(await refreshChangedThreads(90_000)).toBe(true);

    expect(api.listChangedThreads).toHaveBeenCalledTimes(1);
    expect(api.listChangedThreads.mock.calls[0]?.[0]).toBe(90_000);
    expect(row('t1')?.status).toBe('completed');
    expect(row('t2')?.status).toBe('running');
    expect(api.listThreads).not.toHaveBeenCalled();
  });

  test('reloads only the list a thread was created in while away', async () => {
    api.listChangedThreads.mockImplementation(() =>
      page([thread('t-new', { projectId: 'p2' }), thread('t-elsewhere', { projectId: 'p9' })]),
    );

    expect(await refreshChangedThreads(90_000)).toBe(true);

    expect(api.listThreads).toHaveBeenCalledTimes(1);
    expect(api.listThreads.mock.calls[0]?.[0]).toBe('p2');
  });

  test('asks the caller to reload every list when more changed than one read holds', async () => {
    api.listChangedThreads.mockImplementation(() => page([thread('t1')], true));

    expect(await refreshChangedThreads(90_000)).toBe(false);
  });

  test('a failed read falls back to the full reload', async () => {
    api.listChangedThreads.mockImplementation(() => errAsync({ type: 'INTERNAL', message: 'x' }));

    expect(await refreshChangedThreads(90_000)).toBe(false);
  });
});
