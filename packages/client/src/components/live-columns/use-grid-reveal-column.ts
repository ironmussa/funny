import { useEffect, useRef, type RefObject } from 'react';

import type { GridCellAssignments } from '@/lib/grid-storage';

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
 * Scrolls the grid so the column the user is working in is visible: a column
 * just added (header "+", Alt+Shift+N, thread search, drop between columns) and
 * the column of the thread just selected (created in a cell, opened from the
 * thread list). Only the grid container scrolls, never the page around it.
 * Returns the ref to put on the grid's scroll container.
 */
export function useGridRevealColumn(
  columnIds: string[],
  gridCells: GridCellAssignments,
  selectedThreadId: string | null,
): RefObject<HTMLDivElement | null> {
  const containerRef = useRef<HTMLDivElement>(null);
  const gridCols = columnIds.length;
  const prevColumnIdsRef = useRef(columnIds);
  const prevSelectedRef = useRef(selectedThreadId);

  useEffect(() => {
    const prevIds = prevColumnIdsRef.current;
    const prevSelected = prevSelectedRef.current;
    prevColumnIdsRef.current = columnIds;
    prevSelectedRef.current = selectedThreadId;

    const container = containerRef.current;
    if (!container) return;

    let target: number | null = null;
    if (selectedThreadId !== prevSelected) {
      target = columnOfThread(gridCells, selectedThreadId, gridCols);
    }
    if (target === null && columnIds !== prevIds) {
      const before = new Set(prevIds);
      const added = columnIds.findIndex((id) => !before.has(id));
      // Growing the grid from the toolbar adds several columns: show the first.
      if (added !== -1) target = added;
    }
    if (target === null) return;

    // A column focuses its prompt in an animation frame, and that focus scroll
    // would cut a smooth scroll short: reveal after it, in one step. Not
    // cancelled on a re-render: the next run no longer sees this change.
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
      if (next !== null) container.scrollLeft = next;
    });
  }, [columnIds, gridCells, gridCols, selectedThreadId]);

  return containerRef;
}
