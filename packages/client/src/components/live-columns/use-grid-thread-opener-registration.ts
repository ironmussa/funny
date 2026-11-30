import { useEffect, type Dispatch, type SetStateAction } from 'react';

import { createClientLogger } from '@/lib/client-logger';
import type { GridCellAssignments } from '@/lib/grid-storage';

import { withThreadInFirstCell } from './grid-layout';
import { useGridColumnFocus, useGridThreadOpener } from './grid-thread-opener';

const log = createClientLogger('LiveColumnsView');

/**
 * While the grid is mounted, a thread clicked in the thread list opens in it
 * instead of the single view: selected if it is already in a cell, otherwise
 * in the first cell. Either way its column takes the cursor in its prompt and
 * flashes, so the user sees which column the click went to.
 */
export function useGridThreadOpenerRegistration(
  setGridCells: Dispatch<SetStateAction<GridCellAssignments>>,
  selectThread: (threadId: string) => void,
  /** Cells the layout shows (columns × rows); assignments beyond it are hidden. */
  cellCount: number,
): void {
  useEffect(() => {
    const open = (threadId: string) => {
      setGridCells((prev) => withThreadInFirstCell(prev, threadId, cellCount));
      selectThread(threadId);
      useGridColumnFocus.getState().requestFocus(threadId);
      log.info({ threadId }, 'grid.open_from_thread_list');
    };
    useGridThreadOpener.getState().setOpen(open);
    return () => {
      if (useGridThreadOpener.getState().open === open) {
        useGridThreadOpener.getState().setOpen(null);
      }
    };
  }, [setGridCells, selectThread, cellCount]);
}
