import { expect, mock, test } from 'bun:test';

import * as reactVirtual from '@tanstack/react-virtual';
import { renderHook } from '@testing-library/react';

const seen: { useFlushSync?: boolean }[] = [];
mock.module('@tanstack/react-virtual', () => ({
  ...reactVirtual,
  useVirtualizer: (options: { useFlushSync?: boolean }) => {
    seen.push(options);
    return { measure: () => {}, getVirtualItems: () => [], getTotalSize: () => 0 };
  },
}));

const { useGraphVirtualizer } = await import('@/components/commit-graph/use-graph-virtualizer');

// Regression: rendering the new rows inside the scroll event (flushSync, the
// virtualizer's default) froze the History while they mounted.
test('the graph does not render its rows synchronously in the scroll event', () => {
  renderHook(() =>
    useGraphVirtualizer({
      displayEntries: [],
      loadedCount: 0,
      pageOnScroll: false,
      refsRowH: 40,
      rowHeightFor: () => 30,
      loadMore: () => {},
    }),
  );
  expect(seen[0]?.useFlushSync).toBe(false);
});
