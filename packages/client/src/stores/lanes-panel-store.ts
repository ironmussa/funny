import { create } from 'zustand';

/**
 * The Factory lanes dock (`FactoryLanesPane`): its own dockview panel with a
 * tab and a close button, beside the center like the Files dock, so it can
 * stay open beside the review panel. Only its open flag lives here, kept
 * across reloads.
 */

const STORAGE_KEY = 'tool_docks.lanes.open';

function readOpen(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

interface LanesPanelState {
  /** The Factory lanes dock is shown. */
  open: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
}

export const useLanesPanelStore = create<LanesPanelState>()((set, get) => ({
  open: readOpen(),
  setOpen: (open) => {
    if (get().open === open) return;
    try {
      if (open) localStorage.setItem(STORAGE_KEY, '1');
      else localStorage.removeItem(STORAGE_KEY);
    } catch {}
    set({ open });
  },
  toggle: () => get().setOpen(!get().open),
}));
