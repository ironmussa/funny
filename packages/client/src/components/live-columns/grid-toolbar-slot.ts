import { create } from 'zustand';

/**
 * Where the grid view's controls are shown: two slots at the top of the thread
 * list (`SidebarTopBar` registers them), the new column on the left after add
 * project, and the grid size on the right beside the sort. The grid's state
 * stays in `LiveColumnsView`, which renders the controls into these elements
 * through portals, or inline above the grid while no slot is mounted.
 */
interface GridToolbarSlotState {
  /** The left slot: the new column. */
  element: HTMLElement | null;
  /** The right slot: the grid size. */
  sizeElement: HTMLElement | null;
  setElement: (element: HTMLElement | null) => void;
  setSizeElement: (element: HTMLElement | null) => void;
}

export const useGridToolbarSlot = create<GridToolbarSlotState>()((set) => ({
  element: null,
  sizeElement: null,
  setElement: (element) => set({ element }),
  setSizeElement: (sizeElement) => set({ sizeElement }),
}));
