import { useCallback, useEffect } from 'react';
import { create } from 'zustand';

import { saveGridValue } from '@/lib/grid-storage';

import { GRID_COLS_KEY, GRID_ROWS_KEY } from './grid-constants';

/** The grid's size and how to change it. */
export interface GridSizeControl {
  cols: number;
  rows: number;
  onChange: (cols: number, rows: number) => void;
}

/**
 * The shown grid's size, for the thread list's header (`ThreadListTools`),
 * which changes it. The size itself is the state of `LiveColumnsView`.
 */
interface GridSizeState {
  /** Null while no grid is shown. */
  size: GridSizeControl | null;
  setSize: (size: GridSizeControl | null) => void;
}

export const useGridSizeControl = create<GridSizeState>()((set) => ({
  size: null,
  setSize: (size) => set({ size }),
}));

/** Offers the grid's size to the menu while the grid is shown, and remembers a change on the device. */
export function useGridSizeRegistration({
  gridCols,
  gridRows,
  setGridCols,
  setGridRows,
}: {
  gridCols: number;
  gridRows: number;
  setGridCols: (cols: number) => void;
  setGridRows: (rows: number) => void;
}): void {
  const setSize = useGridSizeControl((s) => s.setSize);
  const changeSize = useCallback(
    (cols: number, rows: number) => {
      setGridCols(cols);
      setGridRows(rows);
      saveGridValue(GRID_COLS_KEY, String(cols));
      saveGridValue(GRID_ROWS_KEY, String(rows));
    },
    [setGridCols, setGridRows],
  );
  useEffect(() => {
    setSize({ cols: gridCols, rows: gridRows, onChange: changeSize });
    return () => setSize(null);
  }, [gridCols, gridRows, changeSize, setSize]);
}
