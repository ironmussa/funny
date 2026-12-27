import { describe, expect, mock, test } from 'bun:test';

import { renderHook } from '@testing-library/react';

import { useGraphVirtualizer } from '@/components/commit-graph/use-graph-virtualizer';

describe('useGraphVirtualizer paging', () => {
  test('with no match it asks for a page after each one that loads, while it may page', () => {
    const loadMore = mock(() => {});
    const { rerender } = renderHook(
      ({ loadedCount, pageOnScroll }: { loadedCount: number; pageOnScroll: boolean }) =>
        useGraphVirtualizer({
          displayEntries: [],
          loadedCount,
          pageOnScroll,
          refsRowH: 40,
          rowHeightFor: () => 22,
          loadMore,
        }),
      { initialProps: { loadedCount: 1920, pageOnScroll: false } },
    );
    expect(loadMore).toHaveBeenCalledTimes(0);
    rerender({ loadedCount: 2000, pageOnScroll: true });
    expect(loadMore).toHaveBeenCalledTimes(1);
    rerender({ loadedCount: 2080, pageOnScroll: true });
    expect(loadMore).toHaveBeenCalledTimes(2);
  });
});
