import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { act, renderHook } from '@testing-library/react';

interface ReviewPaneMockState {
  dirtySignal: number;
  dirtyThreadId: string | undefined;
  dirtyCheckouts: string[];
}

const reviewPaneState = ((): ReviewPaneMockState => ({
  dirtySignal: 0,
  dirtyThreadId: undefined,
  dirtyCheckouts: [],
}))();

mock.module('@/stores/review-pane-store', () => ({
  useReviewPaneStore: (selector: (state: typeof reviewPaneState) => unknown) =>
    selector(reviewPaneState),
}));

import { buildThread, seedProjectThreads } from '@/data/threads/testing';
import { useAutoRefreshDiff } from '@/hooks/use-auto-refresh-diff';

describe('useAutoRefreshDiff', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    reviewPaneState.dirtySignal = 0;
    reviewPaneState.dirtyThreadId = undefined;
    reviewPaneState.dirtyCheckouts = [];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('uses the latest committed refresh callback when the debounce fires', () => {
    const initialRefresh = vi.fn();
    const nextRefresh = vi.fn();
    const { rerender } = renderHook(
      ({ onRefresh }: { onRefresh: () => void }) => useAutoRefreshDiff('thread-1', onRefresh, 100),
      { initialProps: { onRefresh: initialRefresh } },
    );

    reviewPaneState.dirtySignal = 1;
    reviewPaneState.dirtyThreadId = 'thread-1';
    rerender({ onRefresh: nextRefresh });
    act(() => vi.advanceTimersByTime(100));

    expect(initialRefresh).not.toHaveBeenCalled();
    expect(nextRefresh).toHaveBeenCalledTimes(1);
  });

  test('a change another thread made in the same folder refreshes, one elsewhere does not', () => {
    seedProjectThreads({
      p1: [
        buildThread({ id: 'one', worktreePath: '/tree', mode: 'worktree' }),
        buildThread({ id: 'elsewhere', worktreePath: '/other', mode: 'worktree' }),
      ],
    });
    const refreshed: string[] = [];
    const views = ['one', 'elsewhere', 'p1'].map((id) =>
      renderHook(() => useAutoRefreshDiff(id, () => refreshed.push(id), 100)),
    );
    const change = (checkout: string) => {
      reviewPaneState.dirtySignal += 1;
      reviewPaneState.dirtyThreadId = 'two';
      reviewPaneState.dirtyCheckouts = [checkout];
      for (const { rerender } of views) rerender();
      act(() => vi.advanceTimersByTime(100));
    };
    change('p1:/tree');
    expect(refreshed).toEqual(['one']);
    change('p1:root');
    expect(refreshed).toEqual(['one', 'p1']);
  });

  // Regression: an agent editing a file every few seconds outlasted the
  // debounce, so each tool call asked for its own diff summary.
  test('after a refresh, signals wait for the minimum interval and then refresh once', () => {
    const onRefresh = vi.fn();
    const signal = (rerender: () => void) => {
      reviewPaneState.dirtySignal += 1;
      reviewPaneState.dirtyThreadId = 'thread-1';
      rerender();
    };
    const { rerender } = renderHook(() =>
      useAutoRefreshDiff('thread-1', onRefresh, 100, true, 1000),
    );

    signal(rerender);
    act(() => vi.advanceTimersByTime(100));
    expect(onRefresh).toHaveBeenCalledTimes(1);

    // Three more edits inside the interval: none refreshes on its own.
    for (let i = 0; i < 3; i++) {
      signal(rerender);
      act(() => vi.advanceTimersByTime(200));
    }
    expect(onRefresh).toHaveBeenCalledTimes(1);

    // The interval ends: one refresh for the three of them.
    act(() => vi.advanceTimersByTime(400));
    expect(onRefresh).toHaveBeenCalledTimes(2);

    // Nothing else changed: the wait ends without another refresh.
    act(() => vi.advanceTimersByTime(5000));
    expect(onRefresh).toHaveBeenCalledTimes(2);

    // A later edit is debounced as before.
    signal(rerender);
    act(() => vi.advanceTimersByTime(100));
    expect(onRefresh).toHaveBeenCalledTimes(3);
  });

  test('another thread is not held by the interval of the previous one', () => {
    const onRefresh = vi.fn();
    const { rerender } = renderHook(
      ({ threadId }: { threadId: string }) =>
        useAutoRefreshDiff(threadId, onRefresh, 100, true, 1000),
      { initialProps: { threadId: 'thread-1' } },
    );

    reviewPaneState.dirtySignal = 1;
    reviewPaneState.dirtyThreadId = 'thread-1';
    rerender({ threadId: 'thread-1' });
    act(() => vi.advanceTimersByTime(100));
    expect(onRefresh).toHaveBeenCalledTimes(1);

    reviewPaneState.dirtySignal = 2;
    reviewPaneState.dirtyThreadId = 'thread-2';
    rerender({ threadId: 'thread-2' });
    act(() => vi.advanceTimersByTime(100));
    expect(onRefresh).toHaveBeenCalledTimes(2);
  });
});
