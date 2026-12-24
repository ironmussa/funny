import { useVirtualizer } from '@tanstack/react-virtual';
import { startTransition, useEffect, useLayoutEffect, useState, type RefObject } from 'react';

import { afterPaint } from '@/lib/after-paint';
import { liveLandings } from '@/stores/live-landing-queue';

import { useListScrollMargin } from './MemoizedMessageList.hooks';
import { VIRTUAL_ROW_GAP_PX } from './MemoizedMessageList.measurement';

/** Rows kept mounted before and after the ones in view: the scroll buffer. */
export const SCROLL_BUFFER_ROWS = 20;
/**
 * The buffer of a list's first paint. Opening a thread mounts its rows in one
 * block, and those out of view were most of it (a 40-row mount held the page
 * 140-270 ms): the rest of the buffer comes after the paint, a step at a time.
 */
export const FIRST_BUFFER_ROWS = 3;
/** Rows each later step adds on each side. */
const BUFFER_STEP_ROWS = 6;
/**
 * Rows mounted, counted from the end, while the viewport has no size to
 * compute a window from: the render before the list is attached, and a thread
 * kept in a hidden panel.
 */
export const ROWS_MOUNTED_WITHOUT_VIEWPORT = 12;

/** The buffer after one more step. */
function nextBufferRows(rows: number): number {
  return Math.min(SCROLL_BUFFER_ROWS, rows + BUFFER_STEP_ROWS);
}

/**
 * The scroll buffer, grown from the first paint's to the full one: one step
 * per painted frame, each a transition, so a click or a keystroke goes first.
 *
 * It does not grow while grid columns wait to land: the rows out of view of
 * the columns that landed came before the conversations still on "loading".
 */
function useScrollBufferRows(): number {
  const [rows, setRows] = useState(FIRST_BUFFER_ROWS);
  useEffect(() => {
    if (rows >= SCROLL_BUFFER_ROWS) return;
    let cancelIdle: (() => void) | undefined;
    const cancelPaint = afterPaint(() => {
      cancelIdle = liveLandings.whenIdle(() => startTransition(() => setRows(nextBufferRows)));
    });
    return () => {
      cancelPaint();
      cancelIdle?.();
    };
  }, [rows]);
  return rows;
}

interface IndexRange {
  startIndex: number;
  endIndex: number;
}

/** The mounted rows of the render before a prepend, at their new indexes. */
interface CarriedRows extends IndexRange {
  /** How many rows were prepended: the rows before this index are the new ones. */
  shift: number;
}

interface PrependCarry extends CarriedRows {
  /** The scroll offset the carry was taken at: it ends when the offset moves. */
  offset: number;
}

/**
 * How far the rows moved when the list's first row changed: the index the
 * previous first row has now. 0 when it did not move or is gone (the thread
 * was reloaded), so nothing is carried.
 */
export function prependShift(
  previousFirstKey: string | undefined,
  indexByKey: ReadonlyMap<string, number>,
): number {
  if (previousFirstKey === undefined) return 0;
  return indexByKey.get(previousFirstKey) ?? 0;
}

/**
 * The indexes of the rows to mount, ascending.
 *
 * - `windowIndexes` are the rows in view plus the buffer, as the virtualizer
 *   computed them. Empty while the viewport has no size: the last rows are
 *   mounted then, where a thread opens.
 * - `carry` replaces them for the render that follows a prepend. The
 *   virtualizer still holds the offset from before the older rows arrived, so
 *   its window is the top of the new page: mounting that would unmount the
 *   rows on screen. They stay mounted until the scroll position has moved by
 *   the height of the new rows and the window follows it. None of the new
 *   rows is mounted meanwhile, so that height is exactly the one the list
 *   holds for them.
 * - The header of the section in view is always mounted: it is stuck to the
 *   viewport's top however far above its row is.
 */
export function mountedRowIndexes({
  windowIndexes,
  visibleStartIndex,
  carry,
  count,
  sectionStartOf,
}: {
  windowIndexes: readonly number[];
  visibleStartIndex: number | null;
  carry: CarriedRows | null;
  count: number;
  sectionStartOf: (index: number) => number;
}): number[] {
  if (count === 0) return [];
  const last = count - 1;
  const { mounted, headerOf } = baseMountedRows({
    windowIndexes,
    visibleStartIndex,
    carry,
    last,
    sectionStartOf,
  });
  if (headerOf !== null && headerOf <= last) mounted.add(sectionStartOf(headerOf));
  return [...mounted].sort((a, b) => a - b);
}

/** Rows to mount before the header of the section in view is added. */
interface BaseMountedRows {
  mounted: Set<number>;
  /** The row whose section header is mounted too; null for none. */
  headerOf: number | null;
}

function indexRange(from: number, to: number): Set<number> {
  const indexes = new Set<number>();
  for (let index = from; index <= to; index++) indexes.add(index);
  return indexes;
}

/** The carried rows, or the window, or the last rows while there is no viewport. */
function baseMountedRows({
  windowIndexes,
  visibleStartIndex,
  carry,
  last,
  sectionStartOf,
}: {
  windowIndexes: readonly number[];
  visibleStartIndex: number | null;
  carry: CarriedRows | null;
  last: number;
  sectionStartOf: (index: number) => number;
}): BaseMountedRows {
  if (carry) return carriedMountedRows(carry, last, sectionStartOf);
  if (windowIndexes.length > 0) {
    return {
      mounted: new Set(windowIndexes.filter((index) => index <= last)),
      headerOf: visibleStartIndex,
    };
  }
  const from = Math.max(0, last + 1 - ROWS_MOUNTED_WITHOUT_VIEWPORT);
  return { mounted: indexRange(from, last), headerOf: from };
}

function carriedMountedRows(
  carry: CarriedRows,
  last: number,
  sectionStartOf: (index: number) => number,
): BaseMountedRows {
  const from = Math.max(0, carry.shift, carry.startIndex);
  const to = Math.min(last, carry.endIndex);
  // A header among the new rows waits for the window that follows.
  const headerOf = from <= to && sectionStartOf(from) >= carry.shift ? from : null;
  return { mounted: indexRange(from, to), headerOf };
}

export interface VirtualWindow {
  /** The rows to mount, ascending. */
  indexes: number[];
  /** Height of the rows `from`..`to` as one block in the list's flow, gaps between them included. */
  spanHeight: (from: number, to: number) => number;
  /** The scroll offset that puts the row's top at the viewport's top. */
  offsetOf: (index: number) => number;
  /** Ref of a mounted row (which carries `data-index`): its real height replaces the estimate. */
  measureElement: (element: HTMLElement | null) => void;
}

/**
 * Which rows of a thread are mounted: the ones in view plus a buffer, which
 * grows to its full size after the first paint.
 *
 * TanStack Virtual keeps the height of every row (an estimate until the row
 * has been mounted and measured) and computes the window from the scroll
 * offset. It positions nothing: the list renders the mounted rows in normal
 * flow and stands in for each run of unmounted rows with one spacer of
 * `spanHeight`. The scroll stays the browser's own, so the virtualizer's
 * compensation for a row that changes size above the viewport is off:
 * `overflow-anchor` already holds the position, and both together moved it
 * twice.
 */
export function useVirtualWindow({
  rowKeys,
  indexByKey,
  estimateRowHeight,
  sectionStartOf,
  scrollRef,
  containerRef,
}: {
  rowKeys: readonly string[];
  indexByKey: ReadonlyMap<string, number>;
  estimateRowHeight: (index: number) => number;
  sectionStartOf: (index: number) => number;
  scrollRef: RefObject<HTMLElement | null>;
  containerRef: RefObject<HTMLElement | null>;
}): VirtualWindow {
  const count = rowKeys.length;
  const scrollMargin = useListScrollMargin(scrollRef, containerRef);
  const bufferRows = useScrollBufferRows();

  const virtualizer = useVirtualizer<HTMLElement, HTMLElement>({
    count,
    getScrollElement: () => scrollRef.current,
    getItemKey: (index) => rowKeys[index] ?? index,
    estimateSize: (index) => Math.max(1, estimateRowHeight(index)),
    gap: VIRTUAL_ROW_GAP_PX,
    overscan: bufferRows,
    scrollMargin,
    // The viewport is shared by the threads: attaching must not move it.
    initialOffset: () => scrollRef.current?.scrollTop ?? 0,
    // A scroll event re-renders through React's scheduler: mounting rows
    // inside the scroll handler held the scroll.
    useFlushSync: false,
  });
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = () => false;

  // The window of the previous render, read before this render computes its own.
  const previousRange = virtualizer.range;
  const offset = virtualizer.scrollOffset ?? 0;
  const firstKey = rowKeys[0];
  const [tracked, setTracked] = useState<{
    firstKey: string | undefined;
    carry: PrependCarry | null;
  }>({ firstKey, carry: null });
  let carry = tracked.carry;
  if (tracked.firstKey !== firstKey) {
    const shift = prependShift(tracked.firstKey, indexByKey);
    carry =
      shift > 0 && previousRange
        ? {
            startIndex: previousRange.startIndex - bufferRows + shift,
            endIndex: previousRange.endIndex + bufferRows + shift,
            shift,
            offset,
          }
        : null;
    setTracked({ firstKey, carry });
  }
  const activeCarry = carry !== null && carry.offset === offset ? carry : null;
  // The rows on screen keep their place when older ones load above them. The
  // browser's scroll anchoring does that when the row it anchors to survives.
  // It does not at the very top of the scroll, nor when the first loaded rows
  // join the section of a message from the new page: React mounts them again
  // in that section's container, and the anchor is gone. The view then showed
  // the top of the new page, where the list asks for the next one: a thread
  // loaded page after page. So the position is checked after the commit and
  // moved by the height of the new rows when the browser did not move it.
  const prepended = tracked.carry;
  useLayoutEffect(() => {
    const viewport = scrollRef.current;
    if (!prepended || !viewport) return;
    const rows = virtualizer.measurementsCache;
    const newRowsHeight = (rows[prepended.shift]?.start ?? 0) - (rows[0]?.start ?? 0);
    if (newRowsHeight <= 0) return;
    const anchored = viewport.scrollTop - prepended.offset > newRowsHeight / 2;
    if (!anchored) viewport.scrollTop = prepended.offset + newRowsHeight;
  }, [prepended, scrollRef, virtualizer]);

  // The carry lasts until the scroll position has moved, which the list hears
  // of on the next frame. It is dropped then even when the offset is the
  // same: a scroll back to the old offset must not bring the old rows back.
  const carried = tracked.carry !== null;
  useEffect(() => {
    if (!carried) return;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        setTracked((current) => (current.carry ? { ...current, carry: null } : current));
      });
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [carried, firstKey]);

  const windowIndexes = virtualizer.getVirtualIndexes();
  const measurements = virtualizer.measurementsCache;
  const indexes = mountedRowIndexes({
    windowIndexes,
    visibleStartIndex: virtualizer.range?.startIndex ?? null,
    carry: activeCarry,
    count,
    sectionStartOf,
  });

  // The virtualizer attaches to the viewport one commit after the list mounts
  // (a parent's ref is set after its children's effects), and moves the scroll
  // to the offset it holds: the 0 this render read. The thread was placed at
  // its end in between, so it was painted from its top for a frame, and its
  // last rows were mounted, thrown away and mounted again. Forgetting the
  // offset until then makes it read `initialOffset`, the viewport's own.
  if (!virtualizer.scrollElement) virtualizer.scrollOffset = null;

  return {
    indexes,
    spanHeight: (from, to) => {
      const first = measurements[from];
      const last = measurements[to];
      return first && last ? Math.max(0, last.end - first.start) : 0;
    },
    offsetOf: (index) => measurements[index]?.start ?? 0,
    measureElement: virtualizer.measureElement,
  };
}
