import { create } from 'zustand';

/**
 * Where the grid view's toolbar (new column, grid size) is shown: a slot at the
 * top of the thread list (`SidebarTopBar` registers it). The grid's state stays
 * in `LiveColumnsView`, which renders the toolbar into this element through a
 * portal, or inline above the grid while no slot is mounted.
 */
interface GridToolbarSlotState {
  element: HTMLElement | null;
  setElement: (element: HTMLElement | null) => void;
}

export const useGridToolbarSlot = create<GridToolbarSlotState>()((set) => ({
  element: null,
  setElement: (element) => set({ element }),
}));
