import { useEffect, type Dispatch, type SetStateAction } from 'react';

import { useStableCallback } from '@/hooks/use-stable-callback';
import { createClientLogger } from '@/lib/client-logger';
import { saveGridValue, type GridCellAssignments } from '@/lib/grid-storage';
import { useUIStore } from '@/stores/ui-store';

import { GRID_COLS_KEY } from './grid-constants';
import {
  opensInNewColumn,
  withInsertedColumn,
  withThreadInColumnAt,
  withThreadInFirstCell,
} from './grid-layout';
import { takePendingGridOpen, useGridColumnFocus, useGridThreadOpener } from './grid-thread-opener';
import { columnOfThread } from './use-grid-reveal-column';

const log = createClientLogger('LiveColumnsView');

interface GridColumnInserts {
  gridCells: GridCellAssignments;
  gridCols: number;
  setGridCells: Dispatch<SetStateAction<GridCellAssignments>>;
  setPendingProjectByCell: Dispatch<SetStateAction<Record<number, string>>>;
  insertColumnAt: (insertIndex: number) => void;
}

/** Shows the thread in a new column at `insertIndex`, selected and focused. */
function openInInsertedColumn(
  { gridCols, setGridCells, setPendingProjectByCell, insertColumnAt }: GridColumnInserts,
  threadId: string,
  insertIndex: number,
): void {
  setGridCells((prev) => withThreadInColumnAt(prev, threadId, insertIndex, gridCols));
  setPendingProjectByCell((prev) => withInsertedColumn(prev, insertIndex, gridCols));
  insertColumnAt(insertIndex);
  saveGridValue(GRID_COLS_KEY, String(gridCols + 1));
  useUIStore.getState().setGridSelectedThreadId(threadId);
  useGridColumnFocus.getState().requestFocus(threadId);
}

/**
 * While the grid is mounted, a thread clicked in the thread list opens in it
 * instead of the single view: selected if it is already in a cell, in a new
 * last column when the grid has several columns, and otherwise in place of the
 * only column's thread (`opensInNewColumn`). Either way its column takes the
 * cursor in its prompt and flashes, so the user sees which column the click
 * went to. A thread asked for before the grid mounted (`showThreadInGrid`)
 * opens the same way on mount.
 */
export function useGridThreadOpenerRegistration(
  options: GridColumnInserts & { gridRows: number },
): void {
  const open = useStableCallback((threadId: string) => {
    const { gridCells, gridCols, gridRows, setGridCells } = options;
    const newColumn = opensInNewColumn(gridCells, threadId, gridCols, gridRows);
    log.info({ threadId, newColumn }, 'grid.open_from_thread_list');
    if (newColumn) {
      openInInsertedColumn(options, threadId, gridCols);
      return;
    }
    setGridCells((prev) => withThreadInFirstCell(prev, threadId, gridCols * gridRows));
    useUIStore.getState().setGridSelectedThreadId(threadId);
    useGridColumnFocus.getState().requestFocus(threadId);
  });
  useEffect(() => {
    useGridThreadOpener.getState().setOpen(open);
    // A thread asked for from another view (a result toast) before the grid mounted.
    const pending = takePendingGridOpen();
    if (pending) open(pending);
    return () => {
      if (useGridThreadOpener.getState().open === open) {
        useGridThreadOpener.getState().setOpen(null);
      }
    };
  }, [open]);
}

interface GridNewThreadOptions {
  gridCells: GridCellAssignments;
  setGridCells: Dispatch<SetStateAction<GridCellAssignments>>;
  /** Compose a new thread on the project in this (empty) cell. */
  presetProjectInCell: (cellIndex: number, projectId: string) => void;
  /** Add a column composing on the project; its cell index, or null when the grid is full. */
  addColumn: (projectId: string, prompt?: string, worktree?: boolean) => number | null;
}

/**
 * While the grid is mounted, a project picked in the command palette starts a
 * new thread in the grid instead of the single thread view: in place of the
 * selected column's thread (which leaves the grid, it is not deleted), like
 * Alt+N, or in a new column when no thread in the grid is selected. A thread
 * that starts with a prompt (from an issue) always takes a new column, so the
 * thread being read stays.
 */
export function useGridNewThreadRegistration(options: GridNewThreadOptions): void {
  const newThread = useStableCallback(
    (projectId: string, prompt?: string, worktree?: boolean): number | null => {
      const { gridCells, setGridCells, presetProjectInCell, addColumn } = options;
      if (prompt !== undefined) return addColumn(projectId, prompt, worktree);
      const selected = useUIStore.getState().gridSelectedThreadId;
      const cellKey = selected
        ? Object.keys(gridCells).find((key) => gridCells[key] === selected)
        : undefined;
      if (cellKey === undefined) return addColumn(projectId);
      const cellIndex = Number(cellKey);
      setGridCells((prev) => {
        const updated = { ...prev };
        delete updated[cellKey];
        return updated;
      });
      useUIStore.getState().setGridSelectedThreadId(null);
      presetProjectInCell(cellIndex, projectId);
      log.info({ cellIndex, projectId, replaced: selected }, 'grid.new_thread_in_selected_cell');
      return cellIndex;
    },
  );
  useEffect(() => {
    useGridThreadOpener.getState().setNewThread(newThread);
    return () => {
      if (useGridThreadOpener.getState().newThread === newThread) {
        useGridThreadOpener.getState().setNewThread(null);
      }
    };
  }, [newThread]);
}

/**
 * While the grid is mounted, a thread that no longer exists (deleted from its
 * column's ⋮ menu or elsewhere, or 404 when its column loads) leaves the grid
 * the way its "Remove from grid" button takes it out (`removeCell`).
 */
export function useGridThreadRemoverRegistration(
  gridCells: GridCellAssignments,
  removeCell: (cellIndex: number) => void,
): void {
  const remove = useStableCallback((threadId: string) => {
    const cellKey = Object.keys(gridCells).find((key) => gridCells[key] === threadId);
    if (cellKey === undefined) return;
    removeCell(Number(cellKey));
    log.info({ threadId, cellIndex: Number(cellKey) }, 'grid.remove_missing_thread');
  });
  useEffect(() => {
    useGridThreadOpener.getState().setRemove(remove);
    return () => {
      if (useGridThreadOpener.getState().remove === remove) {
        useGridThreadOpener.getState().setRemove(null);
      }
    };
  }, [remove]);
}

/**
 * While the grid is mounted, a thread forked from a grid column opens in a
 * new column right after that column, selected and focused, instead of the
 * single thread view, and a thread Alt+clicked in the thread list opens in a
 * new last column. A source not in the grid opens it the way the thread list
 * does (`open`).
 */
export function useGridThreadBesideRegistration(options: GridColumnInserts): void {
  const openBeside = useStableCallback((threadId: string, besideThreadId: string) => {
    const { gridCells, gridCols } = options;
    const col = columnOfThread(gridCells, besideThreadId, gridCols);
    if (col === null) {
      useGridThreadOpener.getState().open?.(threadId);
      log.info({ threadId, besideThreadId }, 'grid.open_beside_fallback');
      return;
    }
    const insertIndex = col + 1;
    openInInsertedColumn(options, threadId, insertIndex);
    log.info({ threadId, besideThreadId, cellIndex: insertIndex }, 'grid.open_beside');
  });
  // Alt+click in the thread list: a new column after the last one. A thread
  // already in the grid opens the way a plain click does.
  const openInNewColumn = useStableCallback((threadId: string) => {
    const { gridCells, gridCols } = options;
    const inGrid = columnOfThread(gridCells, threadId, gridCols) !== null;
    if (inGrid) {
      useGridThreadOpener.getState().open?.(threadId);
      log.info({ threadId, inGrid }, 'grid.open_in_new_column_fallback');
      return;
    }
    openInInsertedColumn(options, threadId, gridCols);
    log.info({ threadId, cellIndex: gridCols }, 'grid.open_in_new_column');
  });
  useEffect(() => {
    const opener = useGridThreadOpener.getState();
    opener.setOpenBeside(openBeside);
    opener.setOpenInNewColumn(openInNewColumn);
    return () => {
      const current = useGridThreadOpener.getState();
      if (current.openBeside === openBeside) current.setOpenBeside(null);
      if (current.openInNewColumn === openInNewColumn) current.setOpenInNewColumn(null);
    };
  }, [openBeside, openInNewColumn]);
}
