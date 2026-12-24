import { useEffect, useRef, type RefObject } from 'react';

import type { GridCellAssignments } from '@/lib/grid-storage';

import { useGridColumnFocus } from './grid-thread-opener';

/**
 * The `scrollLeft` that brings a column fully into the grid's visible area, or
 * null when it is already fully visible. All values are in the container's
 * scroll coordinates (`colLeft` is the column's offset from the content start).
 * A column wider than the view is aligned on its left edge.
 */
export function scrollLeftToReveal(view: {
  scrollLeft: number;
  width: number;
  colLeft: number;
  colWidth: number;
  /** Space to leave between the column and the view's edge (the grid's padding). */
  margin?: number;
}): number | null {
  const { scrollLeft, width, margin = 0 } = view;
  const colLeft = view.colLeft - margin;
  const colWidth = view.colWidth + 2 * margin;
  const colRight = colLeft + colWidth;
  if (colLeft >= scrollLeft && colRight <= scrollLeft + width) return null;
  if (colLeft < scrollLeft || colWidth >= width) return colLeft;
  return colRight - width;
}

/** The column (0-based) showing `threadId`, or null when it is not in the grid. */
export function columnOfThread(
  cells: GridCellAssignments,
  threadId: string | null,
  gridCols: number,
): number | null {
  if (!threadId) return null;
  const key = Object.keys(cells).find((k) => cells[k] === threadId);
  return key === undefined ? null : Number(key) % gridCols;
}

/**
 * The column to bring into view after a change, or null: the column of a
 * thread just selected; the column of a thread the thread list asked for again
 * (a new focus request, even for the thread already selected, whose column the
 * user may have scrolled away from); else the first column just added.
 */
export function columnToReveal(change: {
  cells: GridCellAssignments;
  columnIds: string[];
  prevColumnIds: string[];
  selectedThreadId: string | null;
  prevSelectedThreadId: string | null;
  focusRequest: { threadId: string; nonce: number } | null;
  prevFocusNonce: number | null;
}): number | null {
  const gridCols = change.columnIds.length;
  if (change.selectedThreadId !== change.prevSelectedThreadId) {
    const col = columnOfThread(change.cells, change.selectedThreadId, gridCols);
    if (col !== null) return col;
  }
  const request = change.focusRequest;
  if (request && request.nonce !== change.prevFocusNonce) {
    const col = columnOfThread(change.cells, request.threadId, gridCols);
    if (col !== null) return col;
  }
  if (change.columnIds !== change.prevColumnIds) {
    const before = new Set(change.prevColumnIds);
    const added = change.columnIds.findIndex((id) => !before.has(id));
    // Growing the grid from the toolbar adds several columns: show the first.
    if (added !== -1) return added;
  }
  return null;
}

/**
 * Animated, so the user sees which way the grid moved and does not lose their
 * place; in one step for a user who asked the system for less motion.
 */
function revealBehavior(): ScrollBehavior {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
}

/**
 * Scrolls the grid so the column the user is working in is visible: a column
 * just added (header "+", Alt+Shift+N, thread search, drop between columns) and
 * the column of the thread just selected (created in a cell, opened from the
 * thread list, also when it is already the selected one). Only the grid container scrolls, never the page around it.
 * Returns the ref to put on the grid's scroll container.
 */
export function useGridRevealColumn(
  columnIds: string[],
  gridCells: GridCellAssignments,
  selectedThreadId: string | null,
): RefObject<HTMLDivElement | null> {
  const containerRef = useRef<HTMLDivElement>(null);
  const focusRequest = useGridColumnFocus((s) => s.request);
  const prevColumnIdsRef = useRef(columnIds);
  const prevSelectedRef = useRef(selectedThreadId);
  const prevFocusNonceRef = useRef<number | null>(null);

  useEffect(() => {
    const target = columnToReveal({
      cells: gridCells,
      columnIds,
      prevColumnIds: prevColumnIdsRef.current,
      selectedThreadId,
      prevSelectedThreadId: prevSelectedRef.current,
      focusRequest,
      prevFocusNonce: prevFocusNonceRef.current,
    });
    prevColumnIdsRef.current = columnIds;
    prevSelectedRef.current = selectedThreadId;
    prevFocusNonceRef.current = focusRequest?.nonce ?? null;

    const container = containerRef.current;
    if (!container || target === null) return;

    // In the next frame, once a column just added is laid out. Not cancelled on
    // a re-render: the next run no longer sees this change.
    const revealColumn = target;
    requestAnimationFrame(() => {
      const column = container.querySelector<HTMLElement>(
        `[data-testid="grid-col-${revealColumn}"]`,
      );
      if (!column) return;
      const containerBox = container.getBoundingClientRect();
      const columnBox = column.getBoundingClientRect();
      const next = scrollLeftToReveal({
        scrollLeft: container.scrollLeft,
        width: container.clientWidth,
        colLeft: columnBox.left - containerBox.left + container.scrollLeft,
        colWidth: columnBox.width,
        margin: parseFloat(getComputedStyle(container).paddingLeft) || 0,
      });
      if (next !== null) container.scrollTo({ left: next, behavior: revealBehavior() });
    });
  }, [columnIds, gridCells, selectedThreadId, focusRequest]);

  return containerRef;
}
