import { create } from 'zustand';

import type { ActivitySort } from '@/data/threads/views';

/** How the thread list's Activity section is sorted, remembered on the device. */
interface ActivitySortState {
  sort: ActivitySort;
  setSort: (sort: ActivitySort) => void;
}

const ACTIVITY_SORT_KEY = 'funny:activity-sort';
const SORTS: readonly ActivitySort[] = ['activity', 'created', 'title'];

function readStoredSort(): ActivitySort {
  try {
    const stored = localStorage.getItem(ACTIVITY_SORT_KEY);
    return SORTS.find((s) => s === stored) ?? 'activity';
  } catch {
    return 'activity';
  }
}

export const useActivitySortStore = create<ActivitySortState>((set) => ({
  sort: readStoredSort(),
  setSort: (sort) => {
    try {
      localStorage.setItem(ACTIVITY_SORT_KEY, sort);
    } catch {
      // Storage unavailable (private mode): the choice lasts for this tab only.
    }
    set({ sort });
  },
}));
