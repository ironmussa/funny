import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { act, renderHook } from '@testing-library/react';

interface ReviewPaneMockState {
  dirtySignal: number;
  dirtyThreadId: string | undefined;
}

const reviewPaneState = ((): ReviewPaneMockState => ({
  dirtySignal: 0,
  dirtyThreadId: undefined,
}))();

mock.module('@/stores/review-pane-store', () => ({
  useReviewPaneStore: (selector: (state: typeof reviewPaneState) => unknown) =>
    selector(reviewPaneState),
}));

import { useAutoRefreshDiff } from '@/hooks/use-auto-refresh-diff';

describe('useAutoRefreshDiff', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    reviewPaneState.dirtySignal = 0;
    reviewPaneState.dirtyThreadId = undefined;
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
