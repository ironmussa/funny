/**
 * localStorage utilities for persisting grid cell → thread assignments.
 *
 * Key: `funny:grid-cells:v1`
 * Value: JSON object mapping cell index (string) → threadId.
 *   e.g. { "0": "abc-123", "2": "def-456" }
 *
 * The `:v1` suffix lets a future schema change ignore old data instead of
 * crashing when it can't parse it.
 */

import { createClientLogger } from './client-logger';
import { saveMakingRoom } from './context-usage-storage';

const log = createClientLogger('grid-storage');

export const GRID_CELLS_KEY = 'funny:grid-cells:v1';
const STORAGE_KEY = GRID_CELLS_KEY;

export type GridCellAssignments = Record<string, string>;

export function getGridCells(): GridCellAssignments {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    // SAFETY: STORAGE_KEY is only written by this module and LiveColumnsView, both
    // with JSON.stringify of a GridCellAssignments (cell index → thread id).
    return raw ? (JSON.parse(raw) as GridCellAssignments) : {};
  } catch {
    return {};
  }
}

/**
 * Save the grid's cells or size. A full browser storage only loses the layout
 * for the next load: these writes run in effects and handlers of the grid,
 * where throwing would take the whole view down.
 */
export function saveGridValue(key: string, value: string): void {
  try {
    saveMakingRoom(key, value);
  } catch (err) {
    log.warn('grid not saved', { key, error: String(err) });
  }
}

export function setGridCell(cellIndex: number, threadId: string): GridCellAssignments {
  const cells = getGridCells();
  cells[String(cellIndex)] = threadId;
  saveGridValue(STORAGE_KEY, JSON.stringify(cells));
  return cells;
}

export function clearGridCell(cellIndex: number): GridCellAssignments {
  const cells = getGridCells();
  delete cells[String(cellIndex)];
  saveGridValue(STORAGE_KEY, JSON.stringify(cells));
  return cells;
}

export function getAssignedThreadIds(cells?: GridCellAssignments): string[] {
  const c = cells ?? getGridCells();
  return Object.values(c);
}
