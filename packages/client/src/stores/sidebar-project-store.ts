import { create } from 'zustand';

/**
 * The projects picked in the global sidebar's project selector (none: every
 * project), remembered on the device. It is the project scope of
 * `lib/project-scope.ts`: read and change it through `useProjectScope`
 * (`hooks/use-project-scope.ts`), which keeps it in step with the URL.
 */
interface SidebarProjectState {
  projectIds: string[];
  /** The one picked project, or null when none or several are picked. */
  projectId: string | null;
  setProjectIds: (projectIds: readonly string[]) => void;
  /** Pick one project, or every project (null). */
  setProjectId: (projectId: string | null) => void;
  /**
   * The scratch pads (quick chats) are picked too. With nothing picked (no
   * project, no scratch pads) the thread list shows everything; otherwise it
   * shows the picked projects, and the scratch pads only when this is set.
   */
  scratchPicked: boolean;
  setScratchPicked: (picked: boolean) => void;
}

const SIDEBAR_PROJECTS_KEY = 'funny:sidebar-projects';
/** The key of the single project older versions remembered. */
const LEGACY_SIDEBAR_PROJECT_KEY = 'funny:sidebar-project';

function readStoredProjectIds(): string[] {
  try {
    const stored =
      localStorage.getItem(SIDEBAR_PROJECTS_KEY) ??
      localStorage.getItem(LEGACY_SIDEBAR_PROJECT_KEY) ??
      '';
    return stored.split(',').filter((id) => id !== '');
  } catch {
    return [];
  }
}

function storeProjectIds(projectIds: readonly string[]) {
  try {
    localStorage.removeItem(LEGACY_SIDEBAR_PROJECT_KEY);
    if (projectIds.length > 0) localStorage.setItem(SIDEBAR_PROJECTS_KEY, projectIds.join(','));
    else localStorage.removeItem(SIDEBAR_PROJECTS_KEY);
  } catch {
    // Storage unavailable (private mode): the choice lasts for this tab only.
  }
}

const SIDEBAR_SCRATCH_KEY = 'funny:sidebar-scratch';

function readStoredScratch(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_SCRATCH_KEY) === '1';
  } catch {
    return false;
  }
}

function storeScratch(picked: boolean) {
  try {
    if (picked) localStorage.setItem(SIDEBAR_SCRATCH_KEY, '1');
    else localStorage.removeItem(SIDEBAR_SCRATCH_KEY);
  } catch {
    // Storage unavailable (private mode): the choice lasts for this tab only.
  }
}

const singleOf = (projectIds: readonly string[]): string | null =>
  projectIds.length === 1 ? projectIds[0]! : null;

const initial = readStoredProjectIds();

export const useSidebarProjectStore = create<SidebarProjectState>((set, get) => ({
  projectIds: initial,
  projectId: singleOf(initial),
  setProjectIds: (projectIds) => {
    const next = [...new Set(projectIds)];
    storeProjectIds(next);
    set({ projectIds: next, projectId: singleOf(next) });
  },
  setProjectId: (projectId) => get().setProjectIds(projectId ? [projectId] : []),
  scratchPicked: readStoredScratch(),
  setScratchPicked: (picked) => {
    storeScratch(picked);
    set({ scratchPicked: picked });
  },
}));

/** What the thread list shows for a pick. */
export interface SidebarThreadFilter {
  /** Threads of projects show (the picked ones, or every one when none is picked). */
  showProjects: boolean;
  /** The scratch pads show. */
  showScratch: boolean;
}

/** What the thread list shows for the picked projects and scratch pads. */
export function sidebarThreadFilter(
  projectIds: readonly string[],
  scratchPicked: boolean,
): SidebarThreadFilter {
  const nothingPicked = projectIds.length === 0 && !scratchPicked;
  return {
    showProjects: nothingPicked || projectIds.length > 0,
    showScratch: nothingPicked || scratchPicked,
  };
}
