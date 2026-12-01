import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { isThreadId } from '@funny/shared/thread-id';
import { act, renderHook } from '@testing-library/react';
import { errAsync, okAsync } from 'neverthrow';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

/**
 * openspec `optimistic-thread-create`: the hook chooses the id, seeds the
 * thread before the request goes out, and rolls it back on failure.
 */

const mockApi = (() => ({
  createThread: vi.fn(),
  createIdleThread: vi.fn(),
  createScratchThread: vi.fn(),
  getThread: vi.fn(),
  getThreadEvents: vi.fn(),
}))();
mock.module('@/lib/api', () => ({ api: mockApi }));
mock.module('@/lib/toast-error', () => ({ toastError: vi.fn() }));

const { useThreadCreation } = await import('@/hooks/use-thread-creation');
const { useAuthStore } = await import('@/stores/auth-store');
const { useThreadStore } = await import('@/stores/thread-store');

const opts = { model: 'opus', mode: 'autoEdit', threadMode: 'local' };

function setup(onSeeded = vi.fn(), onFailed = vi.fn(), onSuccess = vi.fn()) {
  const { result } = renderHook(() =>
    useThreadCreation({
      projectId: 'p1',
      defaultThreadMode: 'local',
      toolPermissions: {},
      onSuccess,
      optimistic: { onSeeded, onFailed },
    }),
  );
  return { result, onSeeded, onFailed, onSuccess };
}

beforeEach(() => {
  vi.clearAllMocks();
  installTestDataLayer();
  useAuthStore.setState({ user: { id: 'user-1' } } as never);
  useThreadStore.setState({ threadDataById: {}, selectedThreadId: null, activeThread: null });
  mockApi.getThread.mockReturnValue(okAsync({ id: 'x', messages: [] }));
  mockApi.getThreadEvents.mockReturnValue(okAsync({ events: [] }));
});
afterEach(() => resetTestDataLayer());

describe('useThreadCreation with optimistic handlers', () => {
  test('the thread is seeded and shown before the request, which carries its id', async () => {
    const order: string[] = [];
    const onSeeded = vi.fn((id: string) => {
      order.push('seeded');
      expect(useThreadStore.getState().threadDataById[id]?.optimistic).toBe(true);
    });
    mockApi.createThread.mockImplementation((payload: { id: string }) => {
      order.push('request');
      return okAsync({ id: payload.id, projectId: 'p1', title: 'Go' });
    });
    const { result, onSuccess } = setup(onSeeded);

    await act(() => result.current.createThread('Go', opts));

    expect(order).toEqual(['seeded', 'request']);
    const id = onSeeded.mock.calls[0][0];
    expect(isThreadId(id)).toBe(true);
    expect(mockApi.createThread.mock.calls[0][0].id).toBe(id);
    expect(onSuccess.mock.calls[0][0]).toBe(id);
  });

  test('a failed create discards the thread and reports it', async () => {
    mockApi.createThread.mockReturnValue(errAsync({ type: 'INTERNAL', message: 'runner offline' }));
    const { result, onSeeded, onFailed, onSuccess } = setup();

    let ok = true;
    await act(async () => {
      ok = await result.current.createThread('Go', opts);
    });

    const id = onSeeded.mock.calls[0][0];
    expect(ok).toBe(false);
    expect(onFailed).toHaveBeenCalledWith(id);
    expect(useThreadStore.getState().threadDataById[id]).toBeUndefined();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  test('a runner that minted its own id: ours is dropped, the returned one reported', async () => {
    mockApi.createThread.mockReturnValue(okAsync({ id: 'runner-minted', projectId: 'p1' }));
    const { result, onSeeded, onSuccess } = setup();

    await act(() => result.current.createThread('Go', opts));

    const id = onSeeded.mock.calls[0][0];
    expect(useThreadStore.getState().threadDataById[id]).toBeUndefined();
    expect(onSuccess.mock.calls[0][0]).toBe('runner-minted');
  });

  test('a backlog (idle) create is not optimistic', async () => {
    mockApi.createIdleThread.mockReturnValue(okAsync({ id: 'idle-1', projectId: 'p1' }));
    const { result, onSeeded } = setup();

    await act(() => result.current.createThread('Go', { ...opts, sendToBacklog: true }));

    expect(onSeeded).not.toHaveBeenCalled();
    expect(mockApi.createIdleThread.mock.calls[0][0].id).toBeUndefined();
  });
});
