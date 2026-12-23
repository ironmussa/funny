import { create } from 'zustand';

/** Which of a project's threads the mobile list shows: not done yet, done, or both. */
export type MobileThreadFilter = 'active' | 'done' | 'all';

export const DEFAULT_MOBILE_THREAD_FILTER: MobileThreadFilter = 'active';

interface MobileThreadFilterState {
  filter: MobileThreadFilter;
  setFilter: (filter: MobileThreadFilter) => void;
}

/**
 * Kept outside the list so the choice survives opening a thread and coming
 * back. Not saved on the device: a reload starts on the active threads.
 */
export const useMobileThreadFilterStore = create<MobileThreadFilterState>((set) => ({
  filter: DEFAULT_MOBILE_THREAD_FILTER,
  setFilter: (filter) => set({ filter }),
}));
