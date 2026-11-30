import { useEffect, type Dispatch, type SetStateAction } from 'react';

import { MAX_GRID_COLS } from '@/components/live-columns/grid-constants';
import { useStableCallback } from '@/hooks/use-stable-callback';
import { createClientLogger } from '@/lib/client-logger';
import type { GridCellAssignments } from '@/lib/grid-storage';
import { findThreadById } from '@/stores/store-bridge';
import { useUIStore } from '@/stores/ui-store';

const log = createClientLogger('LiveColumnsView');

/** Which new-thread action a key press asks for in the grid, or null for none. */
export function gridNewThreadAction(
  e: Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>,
): 'replace-column' | 'new-column' | null {
  if (!e.altKey || e.ctrlKey || e.metaKey) return null;
  if (e.key !== 'n' && e.key !== 'N') return null;
  return e.shiftKey ? 'new-column' : 'replace-column';
}

interface GridNewThreadShortcutOptions {
  gridCols: number;
  gridCells: GridCellAssignments;
  setGridCells: Dispatch<SetStateAction<GridCellAssignments>>;
  /** The header "+": pick a project for a new column. */
  openNewColumnPicker: () => void;
  presetProjectInCell: (cellIndex: number, projectId: string) => void;
  pickProjectForCell: (cellIndex: number) => void;
}

/**
 * New-thread shortcuts while the grid is mounted, overriding the global Alt+N:
 * - Alt+N starts a new thread in place of the selected cell's thread: that thread
 *   leaves the grid (it is not deleted) and the cell becomes a compose cell on the
 *   same project. Without a selected thread it adds a column, like Alt+Shift+N.
 * - Alt+Shift+N opens the project picker for a new column.
 * Capture phase + stopImmediatePropagation so the global handler never sees them.
 */
export function useGridNewColumnShortcut(options: GridNewThreadShortcutOptions) {
  const { gridCols, gridCells, setGridCells, openNewColumnPicker } = options;
  const { presetProjectInCell, pickProjectForCell } = options;
  const addColumn = () => {
    if (gridCols >= MAX_GRID_COLS) return;
    openNewColumnPicker();
  };
  const replaceSelectedCell = () => {
    const selected = useUIStore.getState().gridSelectedThreadId;
    const cellKey = selected
      ? Object.keys(gridCells).find((key) => gridCells[key] === selected)
      : undefined;
    if (!selected || cellKey === undefined) {
      addColumn();
      return;
    }
    const cellIndex = Number(cellKey);
    const projectId: string | undefined = findThreadById(selected)?.projectId || undefined;
    setGridCells((prev) => {
      const updated = { ...prev };
      delete updated[cellKey];
      return updated;
    });
    useUIStore.getState().setGridSelectedThreadId(null);
    if (projectId) presetProjectInCell(cellIndex, projectId);
    else pickProjectForCell(cellIndex);
    log.info({ cellIndex, projectId, replaced: selected }, 'replace grid cell with a new thread');
  };
  // Stable identity reading the latest props, so the listener is registered once.
  const run = useStableCallback((action: 'replace-column' | 'new-column') => {
    if (action === 'new-column') addColumn();
    else replaceSelectedCell();
  });

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const action = gridNewThreadAction(e);
      if (!action) return;
      // Also from a column's prompt (focus usually sits there), like the global
      // Alt+N: Alt+N / Alt+Shift+N type nothing.
      e.preventDefault();
      e.stopImmediatePropagation();
      log.info('shortcut.grid_new_thread', { action });
      run(action);
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [run]);
}
