import type { GridCellAssignments } from '@/lib/grid-storage';

/** The thread in the first occupied cell, scanning row-major. Null if empty. */
export function firstPlacedThreadId(
  cells: GridCellAssignments,
  cols: number,
  rows: number,
): string | null {
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const id = cells[String(r * cols + c)];
      if (id) return id;
    }
  }
  return null;
}

/** Where a thread leaving the grid was, and what the grid shows. */
interface ClosedCell {
  /** The cells before the thread leaves. */
  cells: GridCellAssignments;
  cellIndex: number;
  cols: number;
  rows: number;
  /** The columns on screen, left to right (the project scope hides the others). */
  visibleCols: readonly number[];
}

/**
 * The thread that takes the focus when the focused one leaves the grid: another
 * one of its column (below first), else the nearest column to the right, else
 * the nearest to the left. Null when no other thread is shown.
 */
export function threadAfterClosing(closed: ClosedCell): string | null {
  const { cells, cellIndex, cols, rows, visibleCols } = closed;
  const col = cellIndex % cols;
  const row = Math.floor(cellIndex / cols);
  const columnThreads = (c: number) =>
    Array.from({ length: rows }, (_, r) => ({ r, id: cells[String(r * cols + c)] }));
  const own = columnThreads(col);
  const candidates = [
    ...own.filter(({ r }) => r > row),
    ...own.filter(({ r }) => r < row).reverse(),
    ...visibleCols.filter((c) => c > col).flatMap(columnThreads),
    ...visibleCols
      .filter((c) => c < col)
      .reverse()
      .flatMap(columnThreads),
  ];
  return candidates.find(({ id }) => id)?.id ?? null;
}

interface ResolveArgs {
  /** The currently selected thread id (or null). */
  current: string | null;
  /** The set of thread ids currently placed in the grid. */
  placedIds: Set<string>;
  /** The first occupied cell's thread id, row-major (or null). */
  firstPlaced: string | null;
  /** Whether the initial selection resolution has already run. */
  inited: boolean;
  /** Whether the previous run had any placed threads. */
  prevHadThreads: boolean;
}

/**
 * Pure resolution of the grid's selected thread, applied on every cell change.
 *
 * Rules (see the `grid-thread-actions` change):
 * - A selection that's no longer placed (reshuffled out / stale on reload) is
 *   cleared to null. Closing the selected thread moves the selection to
 *   `threadAfterClosing` before this runs.
 * - The first occupied cell is auto-selected ONLY at the initial resolution
 *   (mount / reload) or when threads first appear in a previously-empty grid.
 *   This keeps "a 1×1 grid always has its thread selected".
 */
export function resolveGridSelection({
  current,
  placedIds,
  firstPlaced,
  inited,
  prevHadThreads,
}: ResolveArgs): string | null {
  let sel = current;
  if (sel && !placedIds.has(sel)) sel = null;
  const hasThreads = placedIds.size > 0;
  const firstAppear = !prevHadThreads && hasThreads;
  if (!sel && hasThreads && (!inited || firstAppear)) {
    sel = firstPlaced;
  }
  return sel;
}
