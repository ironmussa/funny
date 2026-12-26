import { create } from 'zustand';

const PROJECT_ORDER_KEY = 'funny:project-order';

function readOrder(): string[] {
  try {
    return (localStorage.getItem(PROJECT_ORDER_KEY) ?? '').split(',').filter((id) => id !== '');
  } catch {
    return [];
  }
}

interface ProjectOrderState {
  /** The project ids in the user's order; empty while they never moved one. */
  order: readonly string[];
  setOrder: (order: readonly string[]) => void;
}

/**
 * The order the user dragged the thread list's projects into. It is theirs, not
 * the project's (`sortOrder` is one for every member), and follows them between
 * browsers (`SYNCED_UI_STATE_KEYS`).
 */
export const useProjectOrderStore = create<ProjectOrderState>((set) => ({
  order: readOrder(),
  setOrder: (order) => {
    try {
      localStorage.setItem(PROJECT_ORDER_KEY, order.join(','));
    } catch {
      // Storage unavailable (private mode): the order lasts for this tab only.
    }
    set({ order });
  },
}));
