/**
 * The factory view's layout, list, board or analytics (openspec
 * factory-pipeline-board, D4), and the board columns the user hid, kept
 * across visits in localStorage.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/** `phases` and `stepper` are experimental layouts, compared against `board`. */
export type FactoryViewLayout = 'list' | 'board' | 'phases' | 'stepper' | 'analytics';

const FACTORY_VIEW_LAYOUTS: readonly FactoryViewLayout[] = [
  'list',
  'board',
  'phases',
  'stepper',
  'analytics',
];

export function isFactoryViewLayout(value: unknown): value is FactoryViewLayout {
  return FACTORY_VIEW_LAYOUTS.some((layout) => layout === value);
}

interface FactoryViewState {
  layout: FactoryViewLayout;
  setLayout: (layout: FactoryViewLayout) => void;
  /** Board column ids the user hid (`FactoryBoardColumnId`). */
  hiddenColumns: string[];
  setColumnHidden: (column: string, hidden: boolean) => void;
  showAllColumns: () => void;
  /** The lanes' popup over the board is open; not kept across visits. */
  lanesOpen: boolean;
  setLanesOpen: (open: boolean) => void;
}

export const useFactoryViewStore = create<FactoryViewState>()(
  persist(
    (set) => ({
      layout: 'list',
      setLayout: (layout) => set({ layout }),
      hiddenColumns: [],
      setColumnHidden: (column, hidden) =>
        set((state) => {
          const rest = state.hiddenColumns.filter((id) => id !== column);
          return { hiddenColumns: hidden ? [...rest, column] : rest };
        }),
      showAllColumns: () => set({ hiddenColumns: [] }),
      lanesOpen: false,
      setLanesOpen: (lanesOpen) => set({ lanesOpen }),
    }),
    {
      name: 'funny:factory-view-layout',
      partialize: (state) => ({ layout: state.layout, hiddenColumns: state.hiddenColumns }),
    },
  ),
);
