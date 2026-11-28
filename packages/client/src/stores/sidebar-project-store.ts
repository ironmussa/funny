import { create } from 'zustand';

/**
 * The project picked in the sidebar's project dropdown, or null for every
 * project, remembered on the device. It is the project scope of
 * `lib/project-scope.ts`: read and change it through `useProjectScope`
 * (`hooks/use-project-scope.ts`), which keeps it in step with the URL.
 */
interface SidebarProjectState {
  projectId: string | null;
  setProjectId: (projectId: string | null) => void;
}

const SIDEBAR_PROJECT_KEY = 'funny:sidebar-project';

function readStoredProjectId(): string | null {
  try {
    return localStorage.getItem(SIDEBAR_PROJECT_KEY) || null;
  } catch {
    return null;
  }
}

function storeProjectId(projectId: string | null) {
  try {
    if (projectId) localStorage.setItem(SIDEBAR_PROJECT_KEY, projectId);
    else localStorage.removeItem(SIDEBAR_PROJECT_KEY);
  } catch {
    // Storage unavailable (private mode): the choice lasts for this tab only.
  }
}

export const useSidebarProjectStore = create<SidebarProjectState>((set) => ({
  projectId: readStoredProjectId(),
  setProjectId: (projectId) => {
    storeProjectId(projectId);
    set({ projectId });
  },
}));
