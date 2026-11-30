import { create } from 'zustand';

/**
 * How the thread list opens a thread while the grid view is shown: in the grid
 * (`withThreadInFirstCell`) instead of navigating to the single thread view.
 * `LiveColumnsView` registers the opener while it is mounted, since the grid's
 * cells are its state.
 */
interface GridThreadOpenerState {
  open: ((threadId: string) => void) | null;
  setOpen: (open: ((threadId: string) => void) | null) => void;
}

export const useGridThreadOpener = create<GridThreadOpenerState>()((set) => ({
  open: null,
  setOpen: (open) => set({ open }),
}));

/** Open the thread in the grid when the grid is shown; false when it is not. */
export function openThreadInGrid(threadId: string): boolean {
  const open = useGridThreadOpener.getState().open;
  if (!open) return false;
  open(threadId);
  return true;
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
