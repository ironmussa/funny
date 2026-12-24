import { create } from 'zustand';

/** The grid's size and how to change it. */
export interface GridSizeControl {
  cols: number;
  rows: number;
  onChange: (cols: number, rows: number) => void;
}

/**
 * What the grid view shares with the top of the thread list (`SidebarTopBar`):
 * the slot its new-thread button is rendered into, through a portal, and the
 * grid size its "more" menu changes. The grid's state stays in
 * `LiveColumnsView`; while no slot is mounted, `GridToolbar` shows both
 * controls above the grid.
 */
interface GridToolbarSlotState {
  /** Where the new-thread button goes. */
  element: HTMLElement | null;
  /** The shown grid's size; null while no grid is shown. */
  size: GridSizeControl | null;
  setElement: (element: HTMLElement | null) => void;
  setSize: (size: GridSizeControl | null) => void;
}

export const useGridToolbarSlot = create<GridToolbarSlotState>()((set) => ({
  element: null,
  size: null,
  setElement: (element) => set({ element }),
  setSize: (size) => set({ size }),
}));
