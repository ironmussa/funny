import { getGridCells } from '@/lib/grid-storage';

import { GRID_COLS_KEY, GRID_ROWS_KEY, MAX_GRID_ROWS } from './grid-constants';

/** The default before a new grid was one cell; it was never saved. */
const OLD_DEFAULT = 2;

function savedCount(key: string): number | null {
  const count = Number(localStorage.getItem(key));
  return count >= 1 ? count : null;
}

/**
 * The size the grid was left with; a new one is a single cell. A grid from when
 * the default was 2 × 2, whose size was not saved, keeps the columns and rows
 * its threads are in.
 */
export function savedGridSize() {
  const lastCell = Math.max(0, ...Object.keys(getGridCells()).map(Number));
  const cols = savedCount(GRID_COLS_KEY) ?? (lastCell > 0 ? OLD_DEFAULT : 1);
  const rows = savedCount(GRID_ROWS_KEY) ?? (lastCell >= cols ? OLD_DEFAULT : 1);
  return { cols, rows: Math.min(rows, MAX_GRID_ROWS) };
}
