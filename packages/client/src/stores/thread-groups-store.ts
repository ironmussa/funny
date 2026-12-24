import { create } from 'zustand';

/** The thread list's collapsible groups; `project:<id>` is a project's threads in Activity. */
export type ThreadGroupId = 'pinned' | 'activity' | 'recent-done' | `project:${string}`;

const COLLAPSED_KEY_PREFIX = 'funny:thread-group-collapsed:';

/** Whether each group is collapsed, by group id; a group without an entry is open. */
interface CollapsedGroups {
  [groupId: string]: boolean;
}

/** Finished threads stay out of the way until asked for; every other group starts open. */
const COLLAPSED_BY_DEFAULT = { 'recent-done': true };

function readCollapsed(): CollapsedGroups {
  const collapsed: CollapsedGroups = { ...COLLAPSED_BY_DEFAULT };
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(COLLAPSED_KEY_PREFIX)) continue;
      collapsed[key.slice(COLLAPSED_KEY_PREFIX.length)] = localStorage.getItem(key) === 'true';
    }
  } catch {
    // Storage unavailable: the defaults.
  }
  return collapsed;
}

interface ThreadGroupsState {
  collapsed: CollapsedGroups;
  setCollapsed: (id: ThreadGroupId, collapsed: boolean) => void;
}

/** Which groups of the thread list the user collapsed, remembered on the device. */
export const useThreadGroupsStore = create<ThreadGroupsState>((set) => ({
  collapsed: readCollapsed(),
  setCollapsed: (id, collapsed) => {
    try {
      localStorage.setItem(COLLAPSED_KEY_PREFIX + id, String(collapsed));
    } catch {
      // Storage unavailable: the choice lasts for this session only.
    }
    set((state) => ({ collapsed: { ...state.collapsed, [id]: collapsed } }));
  },
}));
