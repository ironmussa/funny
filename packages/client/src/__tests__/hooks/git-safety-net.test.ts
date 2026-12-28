import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { renderHook } from '@testing-library/react';

import { declareProjectRoot } from '@/data/git/scopes';
import { getDataLayer } from '@/data/runtime';
import { buildThreadWithMessages } from '@/data/threads/testing';
import { setThreadRoute } from '@/lib/thread-focus';
import { useProjectStore } from '@/stores/project-store';
import { useThreadStore } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';

const fetchForThread = vi.fn();
const fetchProjectStatus = vi.fn();
mock.module('@/data/git/actions', () => ({ fetchForThread, fetchProjectStatus }));

const { GIT_SAFETY_POLL_MS, useGitSafetyPoll } = await import('@/hooks/use-git-safety-poll');
const { useRefreshOnFocus } = await import('@/hooks/use-refresh-on-focus');

function setVisibility(value: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', { value, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
  setVisibility('visible');
  useProjectStore.setState({ selectedProjectId: null });
  useThreadStore.setState({ activeThread: null });
  setThreadRoute({ threadId: null, grid: false });
  useUIStore.setState({ gridSelectedThreadId: null });
});

describe('useGitSafetyPoll', () => {
  test('a shown view asks for its thread every interval, between 30 and 60 s', () => {
    expect(GIT_SAFETY_POLL_MS).toBeGreaterThanOrEqual(30_000);
    expect(GIT_SAFETY_POLL_MS).toBeLessThanOrEqual(60_000);
    const alsoAsk = vi.fn();
    const { unmount } = renderHook(() => useGitSafetyPoll('t1', null, true, alsoAsk));
    expect(fetchForThread).not.toHaveBeenCalled();

    vi.advanceTimersByTime(GIT_SAFETY_POLL_MS * 2);
    expect(fetchForThread.mock.calls).toEqual([['t1'], ['t1']]);
    expect(alsoAsk).toHaveBeenCalledTimes(2);

    unmount();
    vi.advanceTimersByTime(GIT_SAFETY_POLL_MS);
    expect(fetchForThread).toHaveBeenCalledTimes(2);
  });

  test('without a thread it asks for the project', () => {
    renderHook(() => useGitSafetyPoll(undefined, 'p1', true));
    vi.advanceTimersByTime(GIT_SAFETY_POLL_MS);
    expect(fetchProjectStatus).toHaveBeenCalledWith('p1');
    expect(fetchForThread).not.toHaveBeenCalled();
  });

  test('a view that is not shown, or a hidden tab, asks nothing', () => {
    renderHook(() => useGitSafetyPoll('t1', null, false));
    vi.advanceTimersByTime(GIT_SAFETY_POLL_MS);
    expect(fetchForThread).not.toHaveBeenCalled();

    renderHook(() => useGitSafetyPoll('t1', null, true));
    setVisibility('hidden');
    vi.advanceTimersByTime(GIT_SAFETY_POLL_MS * 2);
    expect(fetchForThread).not.toHaveBeenCalled();
  });
});

describe('useRefreshOnFocus', () => {
  /** A view shows the project's own folder. */
  let hideRoot: () => void;
  beforeEach(() => (hideRoot = declareProjectRoot('p1', getDataLayer())));
  afterEach(() => hideRoot());

  test("no view shows the project's folder: nothing is asked about it", () => {
    hideRoot();
    hideRoot = () => {};
    useProjectStore.setState({ selectedProjectId: 'p1' });
    renderHook(() => useRefreshOnFocus());
    window.dispatchEvent(new Event('focus'));
    expect(fetchProjectStatus).not.toHaveBeenCalled();
  });

  test('the window focus refreshes a tab that was never hidden', () => {
    useProjectStore.setState({ selectedProjectId: 'p1' });
    renderHook(() => useRefreshOnFocus());
    window.dispatchEvent(new Event('focus'));
    expect(fetchProjectStatus).toHaveBeenCalledTimes(1);
  });

  // Regression: in the grid it refreshed the last visited thread instead.
  test("refreshes the grid's selected column", () => {
    useThreadStore.setState({ activeThread: buildThreadWithMessages({ id: 't-last' }) });
    setThreadRoute({ threadId: null, grid: true });
    useUIStore.setState({ gridSelectedThreadId: 't-grid' });
    renderHook(() => useRefreshOnFocus());
    window.dispatchEvent(new Event('focus'));
    expect(fetchForThread.mock.calls).toEqual([['t-grid', true]]);
  });

  test('a tab shown and focused at once refreshes once', () => {
    useProjectStore.setState({ selectedProjectId: 'p1' });
    renderHook(() => useRefreshOnFocus());
    setVisibility('visible');
    window.dispatchEvent(new Event('focus'));
    expect(fetchProjectStatus).toHaveBeenCalledTimes(1);
  });
});
