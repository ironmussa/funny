import { create } from 'zustand';

/** The thread list's collapsible groups. */
export type ThreadGroupId = 'pinned' | 'activity' | 'recent-done';

const COLLAPSED_KEY_PREFIX = 'funny:thread-group-collapsed:';

function readCollapsed(id: ThreadGroupId, byDefault: boolean): boolean {
  try {
    const stored = localStorage.getItem(COLLAPSED_KEY_PREFIX + id);
    return stored === null ? byDefault : stored === 'true';
  } catch {
    return byDefault;
  }
}

interface ThreadGroupsState {
  collapsed: Record<ThreadGroupId, boolean>;
  setCollapsed: (id: ThreadGroupId, collapsed: boolean) => void;
}

/** Which groups of the thread list the user collapsed, remembered on the device. */
export const useThreadGroupsStore = create<ThreadGroupsState>((set) => ({
  collapsed: {
    pinned: readCollapsed('pinned', false),
    activity: readCollapsed('activity', false),
    // Finished threads stay out of the way until asked for.
    'recent-done': readCollapsed('recent-done', true),
  },
  setCollapsed: (id, collapsed) => {
    try {
      localStorage.setItem(COLLAPSED_KEY_PREFIX + id, String(collapsed));
    } catch {
      // Storage unavailable: the choice lasts for this session only.
    }
    set((state) => ({ collapsed: { ...state.collapsed, [id]: collapsed } }));
  },
}));
