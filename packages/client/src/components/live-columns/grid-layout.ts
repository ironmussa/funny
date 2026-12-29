import { SCRATCH_PICK } from '@/components/live-columns/scratch-pick';
import type { GridCellAssignments } from '@/lib/grid-storage';

/**
 * Drops column `col` from a cell-index → value map laid out with `oldCols`
 * columns, shifting the columns to its right one step left.
 */
export function withoutColumn(assignments: Record<string, string>, col: number, oldCols: number) {
  const newCols = oldCols - 1;
  return Object.fromEntries(
    Object.entries(assignments).flatMap(([key, val]) => {
      const oldIdx = Number(key);
      const oldCol = oldIdx % oldCols;
      const oldRow = Math.floor(oldIdx / oldCols);
      if (oldCol === col) return [];
      const newCol = oldCol > col ? oldCol - 1 : oldCol;
      return [[String(oldRow * newCols + newCol), val] as const];
    }),
  );
}

/** True when no cell of column `col` (in a `cols` × `rows` grid) holds a value. */
export function isColumnEmpty(
  assignments: Record<string, string>,
  col: number,
  cols: number,
  rows: number,
): boolean {
  return Array.from({ length: rows }).every((_, r) => !assignments[String(r * cols + col)]);
}

/**
 * `cells` without column `col` when it holds no thread (nor, in `pending`, a
 * project being composed on) and is not the grid's only column: the column a
 * thread left goes with it, as "Remove from grid" does. `cols` is the count
 * after the change; `removed` the column that went, or null.
 */
export interface ClosedColumnLayout {
  cells: GridCellAssignments;
  pending: Record<string, string>;
  cols: number;
  removed: number | null;
}

export function withEmptiedColumnClosed(
  cells: GridCellAssignments,
  pending: Record<string, string>,
  col: number,
  cols: number,
  rows: number,
): ClosedColumnLayout {
  const keep: ClosedColumnLayout = { cells, pending, cols, removed: null };
  if (cols <= 1) return keep;
  if (!isColumnEmpty(cells, col, cols, rows) || !isColumnEmpty(pending, col, cols, rows)) {
    return keep;
  }
  return {
    cells: withoutColumn(cells, col, cols),
    pending: withoutColumn(pending, col, cols),
    cols: cols - 1,
    removed: col,
  };
}

/**
 * A thread dropped on cell `cellIndex`: it leaves the cell it was in, and a
 * thread already in the target takes that cell when the dragged one came from
 * the grid (a swap). Answers the new cells and the column the thread left
 * (null when it came from outside the grid).
 */
export interface CellDrop {
  cells: GridCellAssignments;
  sourceCol: number | null;
}

export function withThreadDroppedOnCell(
  cells: GridCellAssignments,
  threadId: string,
  cellIndex: number,
  cols: number,
): CellDrop {
  const updated = { ...cells };
  let sourceKey: string | undefined;
  for (const [key, val] of Object.entries(updated)) {
    if (val === threadId) {
      sourceKey = key;
      delete updated[key];
    }
  }
  const existingThreadId = updated[String(cellIndex)];
  if (existingThreadId && sourceKey) updated[sourceKey] = existingThreadId;
  updated[String(cellIndex)] = threadId;
  return {
    cells: updated,
    sourceCol: sourceKey === undefined ? null : Number(sourceKey) % cols,
  };
}

/**
 * Inserts an empty column at `insertIndex` into a cell-index → value map laid
 * out with `oldCols` columns, shifting columns at or to the right of
 * `insertIndex` one step right.
 */
export function withInsertedColumn(
  assignments: Record<string, string>,
  insertIndex: number,
  oldCols: number,
) {
  const newCols = oldCols + 1;
  return Object.fromEntries(
    Object.entries(assignments).map(([key, val]) => {
      const oldIdx = Number(key);
      const oldCol = oldIdx % oldCols;
      const oldRow = Math.floor(oldIdx / oldCols);
      const newCol = oldCol < insertIndex ? oldCol : oldCol + 1;
      return [String(oldRow * newCols + newCol), val] as const;
    }),
  );
}

/**
 * Column ids no other allocator gives. A hot update runs the grid's module again
 * while its columns keep their ids: a count that starts over repeated them.
 */
export function columnIdAllocator(): () => string {
  const allocator = Math.random().toString(36).slice(2, 10);
  let next = 0;
  return () => `col-${allocator}-${next++}`;
}

/** Creates `count` fresh column IDs using `nextId`. */
export function createColumnIds(count: number, nextId: () => string): string[] {
  return Array.from({ length: count }, () => nextId());
}

/**
 * Resizes a list of stable column IDs to `nextCount`, keeping existing IDs in
 * place so surviving columns don't remount.
 */
export function resizeColumnIds(ids: string[], nextCount: number, nextId: () => string): string[] {
  if (nextCount <= ids.length) return ids.slice(0, nextCount);
  return [...ids, ...createColumnIds(nextCount - ids.length, nextId)];
}

/** Removes the column ID at `col`, preserving the IDs of all other columns. */
export function removeColumnId(ids: string[], col: number): string[] {
  return ids.filter((_, index) => index !== col);
}

/** Inserts `id` at `insertIndex`, preserving the IDs of all other columns. */
export function insertColumnId(ids: string[], insertIndex: number, id: string): string[] {
  return [...ids.slice(0, insertIndex), id, ...ids.slice(insertIndex)];
}

/**
 * Whether a thread opened from the thread list takes a new last column: when
 * the grid has several columns, so none of the threads being read is replaced.
 * Not when a visible cell already shows it, nor in a grid without a thread,
 * whose first cell takes it.
 */
export function opensInNewColumn(
  cells: GridCellAssignments,
  threadId: string,
  cols: number,
  rows: number,
): boolean {
  if (cols <= 1) return false;
  const visible = Object.entries(cells).flatMap(([key, id]) =>
    Number(key) < cols * rows ? [id] : [],
  );
  return visible.length > 0 && !visible.includes(threadId);
}

/**
 * Where a thread opened from the thread list goes in a grid that gives it no
 * new column (`opensInNewColumn`): a
 * thread already in a visible cell (index below `cellCount`) stays where it is
 * (the caller selects it); any other thread takes the first cell, replacing
 * the thread there. Assignments outlive a smaller layout (a 3×1 grid set to
 * 1×1 keeps cells 1 and 2), so a thread only in such a hidden cell moves to
 * the first one instead of being selected out of sight.
 */
export function withThreadInFirstCell(
  assignments: GridCellAssignments,
  threadId: string,
  cellCount: number,
): GridCellAssignments {
  const entries = Object.entries(assignments);
  const visible = entries.some(([key, id]) => id === threadId && Number(key) < cellCount);
  if (visible) return assignments;
  const rest = entries.filter(([key, id]) => id !== threadId || key === '0');
  return { ...Object.fromEntries(rest), '0': threadId };
}

/**
 * Places `threadId` in the top cell of a new column appended to a grid laid
 * out with `oldCols` columns (the thread search popup of the grid).
 */
export function withThreadInNewColumn(
  assignments: GridCellAssignments,
  threadId: string,
  oldCols: number,
): GridCellAssignments {
  return withThreadInColumnAt(assignments, threadId, oldCols, oldCols);
}

/**
 * Places `threadId` in the top cell of a new column inserted at `insertIndex`
 * into a grid laid out with `oldCols` columns; columns at or right of it shift
 * one step right (a fork opens beside the thread it was forked from). A cell
 * a smaller layout hides may still hold the thread: it leaves that one.
 */
export function withThreadInColumnAt(
  assignments: GridCellAssignments,
  threadId: string,
  insertIndex: number,
  oldCols: number,
): GridCellAssignments {
  return {
    ...withInsertedColumn(
      Object.fromEntries(Object.entries(assignments).filter(([, id]) => id !== threadId)),
      insertIndex,
      oldCols,
    ),
    [String(insertIndex)]: threadId,
  };
}

/**
 * The project a cell holds: its thread's (undefined while unknown), the one it
 * composes on (a quick chat has none: ''), or null for an empty cell.
 */
function cellProject(
  cells: GridCellAssignments,
  pendingProjectByCell: Record<number, string>,
  cellIndex: number,
  projectOfThread: (threadId: string) => string | undefined,
): string | undefined | null {
  const threadId = cells[String(cellIndex)];
  if (threadId) return projectOfThread(threadId);
  const pending = pendingProjectByCell[cellIndex];
  if (!pending) return null;
  return pending === SCRATCH_PICK ? '' : pending;
}

/**
 * The columns the project scope hides: a column whose threads (and pending
 * compose project) all belong to projects outside the scope. A column holding
 * nothing, a scratch thread, or a thread whose project is not known yet stays
 * shown. Nothing is hidden when the scope is every project (empty).
 */
export function columnsOutOfScope(
  cells: GridCellAssignments,
  pendingProjectByCell: Record<number, string>,
  cols: number,
  rows: number,
  projectOfThread: (threadId: string) => string | undefined,
  scope: readonly string[],
): Set<number> {
  const hidden = new Set<number>();
  if (scope.length === 0) return hidden;
  const inScope = new Set(scope);
  for (let c = 0; c < cols; c++) {
    const projects: (string | undefined)[] = [];
    for (let r = 0; r < rows; r++) {
      const cellIndex = r * cols + c;
      const project = cellProject(cells, pendingProjectByCell, cellIndex, projectOfThread);
      if (project !== null) projects.push(project);
    }
    if (projects.length === 0) continue;
    if (projects.every((p) => p !== undefined && p !== '' && !inScope.has(p))) hidden.add(c);
  }
  return hidden;
}
