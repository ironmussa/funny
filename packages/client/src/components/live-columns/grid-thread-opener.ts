import { create } from 'zustand';

import { removeThreadFromGridCells } from '@/lib/grid-storage';
import { buildPath } from '@/lib/url';
import { useUIStore } from '@/stores/ui-store';

/**
 * How the thread list opens a thread while the grid view is shown: in the grid
 * (`withThreadInFirstCell`) instead of navigating to the single thread view.
 * `LiveColumnsView` registers the opener while it is mounted, since the grid's
 * cells are its state.
 */
interface GridThreadOpenerState {
  open: ((threadId: string) => void) | null;
  setOpen: (open: ((threadId: string) => void) | null) => void;
  /**
   * Add a column composing a new thread on `projectId`; answers the index of
   * the cell it composes in, or null when the grid has no room for a column.
   */
  newThread: ((projectId: string) => number | null) | null;
  setNewThread: (newThread: ((projectId: string) => number | null) | null) => void;
  /** Take the thread's cell out of the grid, as its "Remove from grid" button does. */
  remove: ((threadId: string) => void) | null;
  setRemove: (remove: ((threadId: string) => void) | null) => void;
}

export const useGridThreadOpener = create<GridThreadOpenerState>()((set) => ({
  open: null,
  setOpen: (open) => set({ open }),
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
  const remove = useGridThreadOpener.getState().remove;
  if (remove) remove(threadId);
  else removeThreadFromGridCells(threadId);
}

/** Open the thread in the grid when the grid is shown; false when it is not. */
export function openThreadInGrid(threadId: string): boolean {
  const open = useGridThreadOpener.getState().open;
  if (!open) return false;
  open(threadId);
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
  ui.setLiveColumnsOpen(true);
  navigate(buildPath('/threads'));
}

/**
 * Start a new thread on `projectId` in a new grid column when the grid is
 * shown (the command palette's project pick). `shown: false` when the grid is
 * not mounted; `cellIndex` is null when the grid is full.
 */
export function newThreadInGrid(
  projectId: string,
): { shown: false } | { shown: true; cellIndex: number | null } {
  const newThread = useGridThreadOpener.getState().newThread;
  if (!newThread) return { shown: false };
  return { shown: true, cellIndex: newThread(projectId) };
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
