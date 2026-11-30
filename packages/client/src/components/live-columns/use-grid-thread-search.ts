import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';

import { toast } from '@/components/ui/toast';
import { useStableCallback } from '@/hooks/use-stable-callback';
import { createClientLogger } from '@/lib/client-logger';
import type { GridCellAssignments } from '@/lib/grid-storage';
import { useUIStore } from '@/stores/ui-store';

import { GRID_COLS_KEY, MAX_GRID_COLS } from './grid-constants';
import { withInsertedColumn, withThreadInNewColumn } from './grid-layout';
import { useGridColumnFocus } from './grid-thread-opener';

const log = createClientLogger('LiveColumnsView');

/** True for the keys that open the grid's thread search popup: Ctrl+Alt+L or Ctrl+Shift+L. */
export function isGridThreadSearchKey(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>,
): boolean {
  if (!e.ctrlKey || e.metaKey) return false;
  // Alt XOR Shift: Ctrl+Alt+Shift+L is not ours.
  if (e.altKey === e.shiftKey) return false;
  // `code` too: on some layouts Ctrl+Alt (AltGr) changes `key`.
  return e.key === 'l' || e.key === 'L' || e.code === 'KeyL';
}

interface GridThreadSearchOptions {
  gridThreadIds: Set<string>;
  gridCols: number;
  setGridCells: Dispatch<SetStateAction<GridCellAssignments>>;
  setPendingProjectByCell: Dispatch<SetStateAction<Record<number, string>>>;
  insertColumnAt: (insertIndex: number) => void;
}

/**
 * While the grid is mounted, Ctrl+Alt+L / Ctrl+Shift+L open the thread search as
 * a popup over the grid instead of navigating to the thread list page. The
 * chosen thread opens in a new column at the right; a thread already in the
 * grid is selected where it is. Returns the props of the `ThreadPickerDialog`.
 * Capture phase + stopImmediatePropagation so the global Ctrl+Shift+L never sees it.
 */
export function useGridThreadSearch(options: GridThreadSearchOptions) {
  const { gridThreadIds, gridCols, setGridCells, setPendingProjectByCell, insertColumnAt } =
    options;
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  const show = useStableCallback(() => setOpen(true));
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!isGridThreadSearchKey(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      log.info('shortcut.grid_thread_search');
      show();
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [show]);

  const onSelect = useCallback(
    (threadId: string) => {
      const alreadyInGrid = gridThreadIds.has(threadId);
      if (!alreadyInGrid) {
        if (gridCols >= MAX_GRID_COLS) {
          toast.info(t('live.gridFull', 'Grid is full'));
          return;
        }
        const oldCols = gridCols;
        setGridCells((prev) => withThreadInNewColumn(prev, threadId, oldCols));
        setPendingProjectByCell((prev) => withInsertedColumn(prev, oldCols, oldCols));
        insertColumnAt(oldCols);
        localStorage.setItem(GRID_COLS_KEY, String(oldCols + 1));
      }
      useUIStore.getState().setGridSelectedThreadId(threadId);
      useGridColumnFocus.getState().requestFocus(threadId);
      log.info({ threadId, alreadyInGrid }, 'grid.open_from_search');
    },
    [gridThreadIds, gridCols, setGridCells, setPendingProjectByCell, insertColumnAt, t],
  );

  return { open, onOpenChange: setOpen, onSelect };
}
