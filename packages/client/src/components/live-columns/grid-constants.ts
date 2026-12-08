/**
 * The size of the grid picker. Rows are capped at MAX_GRID_ROWS; columns are
 * not: adding a thread to a grid of MAX_GRID_COLS columns adds another column
 * (the grid scrolls sideways).
 */
export const MAX_GRID_COLS = 10;
export const MAX_GRID_ROWS = 5;

/** localStorage keys for the grid's persisted column / row counts. */
export const GRID_COLS_KEY = 'funny:grid-cols:v1';
export const GRID_ROWS_KEY = 'funny:grid-rows:v1';
