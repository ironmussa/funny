import { create } from 'zustand';

import { createClientLogger } from '@/lib/client-logger';
import { GRID_CELLS_KEY, getGridCells } from '@/lib/grid-storage';
import { buildPath } from '@/lib/url';
import { useThreadHistoryStore } from '@/stores/thread-history-store';
import { useUIStore } from '@/stores/ui-store';

import { GRID_COLS_KEY, GRID_ROWS_KEY, MAX_GRID_ROWS } from './grid-constants';
import { withEmptiedColumnClosed } from './grid-layout';

const log = createClientLogger('LiveColumnsView');

type NewGridThread = (projectId: string, prompt?: string, worktree?: boolean) => number | null;

/**
 * How the thread list opens a thread while the grid view is shown: in the grid
 * (`withThreadInFirstCell`) instead of navigating to the single thread view.
 * `LiveColumnsView` registers the opener while it is mounted, since the grid's
 * cells are its state.
 */
interface GridThreadOpenerState {
  open: ((threadId: string) => void) | null;
  setOpen: (open: ((threadId: string) => void) | null) => void;
  /** Open `threadId` in a new column right after the column of `besideThreadId`. */
  openBeside: ((threadId: string, besideThreadId: string) => void) | null;
  setOpenBeside: (openBeside: ((threadId: string, besideThreadId: string) => void) | null) => void;
  /** Open `threadId` in a new column appended after the last one (Alt+click in the thread list). */
  openInNewColumn: ((threadId: string) => void) | null;
  setOpenInNewColumn: (openInNewColumn: ((threadId: string) => void) | null) => void;
  /**
   * Add a column composing a new thread on `projectId`; answers the index of
   * the cell it composes in, or null when the grid has no room for a column.
   * With a `prompt`, the composer starts with it; with `worktree`, in worktree
   * mode whatever the project's default is.
   */
  newThread: NewGridThread | null;
  setNewThread: (newThread: NewGridThread | null) => void;
  /** Take the thread's cell out of the grid, as its "Remove from grid" button does. */
  remove: ((threadId: string) => void) | null;
  setRemove: (remove: ((threadId: string) => void) | null) => void;
}

export const useGridThreadOpener = create<GridThreadOpenerState>()((set) => ({
  open: null,
  setOpen: (open) => set({ open }),
  openBeside: null,
  setOpenBeside: (openBeside) => set({ openBeside }),
  openInNewColumn: null,
  setOpenInNewColumn: (openInNewColumn) => set({ openInNewColumn }),
  newThread: null,
  setNewThread: (newThread) => set({ newThread }),
  remove: null,
  setRemove: (remove) => set({ remove }),
}));

/**
 * Drop a thread that no longer exists (deleted, or its share revoked) from the
 * grid: its cell is removed as its "Remove from grid" button does when the grid
 * is mounted, and from the saved cells otherwise, so the grid never keeps a
 * column loading a thread that cannot load.
 */
export function removeThreadFromGrid(threadId: string): void {
  useThreadHistoryStore.getState().forgetThread(threadId);
  const remove = useGridThreadOpener.getState().remove;
  if (remove) remove(threadId);
  else removeThreadFromSavedGrid(threadId);
}

/**
 * The grid is not mounted (another view is shown): drop the thread from the
 * saved cells and close its column when nothing is left in it, as the mounted
 * grid does. Keeping the saved column count would show an empty column per
 * removed thread the next time the grid opens.
 */
function removeThreadFromSavedGrid(threadId: string): void {
  const cells = getGridCells();
  const key = Object.keys(cells).find((k) => cells[k] === threadId);
  if (key === undefined) return;
  const kept = Object.fromEntries(Object.entries(cells).filter(([, id]) => id !== threadId));
  const savedCols = Number(localStorage.getItem(GRID_COLS_KEY));
  const savedRows = Number(localStorage.getItem(GRID_ROWS_KEY));
  // Same fallbacks as the grid's own reads (2 × 2 when nothing was saved).
  const cols = savedCols >= 1 ? savedCols : 2;
  const rows = savedRows >= 1 ? Math.min(savedRows, MAX_GRID_ROWS) : 2;
  const closed = withEmptiedColumnClosed(kept, {}, Number(key) % cols, cols, rows);
  localStorage.setItem(GRID_CELLS_KEY, JSON.stringify(closed.cells));
  if (closed.removed !== null) {
    localStorage.setItem(GRID_COLS_KEY, String(closed.cols));
    log.info({ threadId, col: closed.removed }, 'grid.close_saved_column_of_removed_thread');
  }
}

/** Open the thread in the grid when the grid is shown; false when it is not. */
export function openThreadInGrid(threadId: string): boolean {
  const open = useGridThreadOpener.getState().open;
  if (!open) return false;
  open(threadId);
  return true;
}

/**
 * Open the thread in a new column appended to the grid when the grid is shown
 * (Alt+click on a thread list row); false when it is not.
 */
export function openThreadInNewGridColumn(threadId: string): boolean {
  const openInNewColumn = useGridThreadOpener.getState().openInNewColumn;
  if (!openInNewColumn) return false;
  openInNewColumn(threadId);
  return true;
}

/**
 * Open a thread in a new grid column right after the column showing
 * `besideThreadId` (a fork beside its source) when the grid is shown; false
 * when it is not, so the caller opens the single view instead.
 */
export function openThreadBesideInGrid(threadId: string, besideThreadId: string): boolean {
  const openBeside = useGridThreadOpener.getState().openBeside;
  if (!openBeside) return false;
  openBeside(threadId, besideThreadId);
  return true;
}

/** A thread to open once the grid mounts (`showThreadInGrid` from another view). */
let pendingGridOpen: string | null = null;

/** Take the thread waiting for the grid to mount, if any. */
export function takePendingGridOpen(): string | null {
  const threadId = pendingGridOpen;
  pendingGridOpen = null;
  return threadId;
}

/**
 * Show the thread in the grid view from anywhere (a result toast's "View"):
 * when the grid is shown, its column is selected (or the thread placed in the
 * first cell) and flashes; otherwise the grid view opens, as the view switcher
 * opens it, and does the same once it is mounted.
 */
export function showThreadInGrid(threadId: string, navigate: (path: string) => void): void {
  if (openThreadInGrid(threadId)) return;
  pendingGridOpen = threadId;
  const ui = useUIStore.getState();
  if (ui.testRunnerOpen) ui.setTestRunnerOpen(false);
  // Selected before the grid shows, so the column selected last is not the
  // focused thread for a moment (the thread history would record it).
  ui.setGridSelectedThreadId(threadId);
  navigate(buildPath('/threads'));
}

/**
 * Start a new thread on `projectId` in a new grid column when the grid is
 * shown (the command palette's project pick). `shown: false` when the grid is
 * not mounted; `cellIndex` is null when the grid is full. With a `prompt` (a
 * thread about an issue) it always takes a new column, with the prompt written.
 */
export function newThreadInGrid(
  projectId: string,
  prompt?: string,
  worktree?: boolean,
): { shown: false } | { shown: true; cellIndex: number | null } {
  const newThread = useGridThreadOpener.getState().newThread;
  if (!newThread) return { shown: false };
  return { shown: true, cellIndex: newThread(projectId, prompt, worktree) };
}

/**
 * A request, from the thread list, for the grid column showing `threadId` to
 * put the cursor in its prompt and flash its border. The column consumes it
 * once it is mounted and loaded, so a thread just placed in a cell gets it too.
 * `nonce` lets the same thread be asked again (a second click flashes again).
 */
interface GridColumnFocusState {
  request: { threadId: string; nonce: number } | null;
  requestFocus: (threadId: string) => void;
  /** Clear the request if it is still the one with `nonce`. */
  consume: (nonce: number) => void;
}

let focusNonce = 0;

export const useGridColumnFocus = create<GridColumnFocusState>()((set, get) => ({
  request: null,
  requestFocus: (threadId) => set({ request: { threadId, nonce: ++focusNonce } }),
  consume: (nonce) => {
    if (get().request?.nonce === nonce) set({ request: null });
  },
}));
