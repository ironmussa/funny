import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useRef } from 'react';

import type { GraphEntry } from '@/components/commit-graph/graph-entry';

/**
 * The virtualizer over the displayed commit rows, re-measured when the row
 * heights change, paging in more history as the last rows come into view.
 *
 * Opted out of the React Compiler: the virtualizer is one stable object whose
 * getters (`getVirtualItems`, `getTotalSize`) change on every scroll, so a
 * compiled memo keyed on the object would keep returning stale values. The
 * list reads `virtualItems` / `totalSize` from here, never off the instance.
 */
export function useGraphVirtualizer({
  displayEntries,
  loadedCount,
  pageOnScroll,
  refsRowH,
  rowHeightFor,
  loadMore,
}: {
  displayEntries: GraphEntry[];
  /** How many commits are loaded (filtered or not): each new page checks the end again. */
  loadedCount: number;
  /** Ask for the next page near the end of the list. */
  pageOnScroll: boolean;
  refsRowH: number;
  rowHeightFor: (entry: GraphEntry) => number;
  loadMore: () => void;
}) {
  'use no memo';
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: displayEntries.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => rowHeightFor(displayEntries[index]),
    getItemKey: (index) => displayEntries[index].hash,
    overscan: 12,
    // Re-render on scroll through React's scheduler, not a blocking flushSync.
    useFlushSync: false,
  });

  // Re-measure when the row heights change (font-size setting toggled).
  useEffect(() => {
    virtualizer.measure();
  }, [refsRowH, virtualizer]);

  const virtualItems = virtualizer.getVirtualItems();
  const totalSize = virtualizer.getTotalSize();
  const lastIndex = virtualItems[virtualItems.length - 1]?.index;
  const displayCount = displayEntries.length;
  useEffect(() => {
    if (!pageOnScroll) return;
    // With no match yet there are no rows: the end of the list is in view.
    const endInView =
      displayCount === 0 || (lastIndex !== undefined && lastIndex >= displayCount - 5);
    if (endInView) loadMore();
  }, [lastIndex, displayCount, loadedCount, pageOnScroll, loadMore]);

  return { scrollRef, virtualizer, virtualItems, totalSize };
}
