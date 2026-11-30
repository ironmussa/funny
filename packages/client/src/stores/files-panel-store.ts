import { create } from 'zustand';

/**
 * The Files dock (the project's file tree, `ProjectFilesPane`): its own
 * dockview panel with a tab and a close button, beside the center like the
 * Desktop dock. Only its open flag lives here, kept across reloads.
 */

const STORAGE_KEY = 'tool_docks.files.open';

function readOpen(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

interface FilesPanelState {
  /** The Files dock is shown. */
  open: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
}

export const useFilesPanelStore = create<FilesPanelState>()((set, get) => ({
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
