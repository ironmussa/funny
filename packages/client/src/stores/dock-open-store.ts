import { create } from 'zustand';

/** A side dock's open flag, kept across reloads. */
export interface DockOpenState {
  /** The dock is shown. */
  open: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
}

function readOpen(storageKey: string): boolean {
  try {
    return localStorage.getItem(storageKey) === '1';
  } catch {
    return false;
  }
}

/**
 * The store of a side dock that keeps only its open flag (Files, Factory
 * lanes), saved in `localStorage` under `storageKey`.
 */
export function createDockOpenStore(storageKey: string) {
  return create<DockOpenState>()((set, get) => ({
    open: readOpen(storageKey),
    setOpen: (open) => {
      if (get().open === open) return;
      try {
        if (open) localStorage.setItem(storageKey, '1');
        else localStorage.removeItem(storageKey);
      } catch {}
      set({ open });
    },
    toggle: () => get().setOpen(!get().open),
  }));
}
