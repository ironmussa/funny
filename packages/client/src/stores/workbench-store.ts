import { create } from 'zustand';

/**
 * What React reads about the right workbench (openspec `unified-tool-workbench`).
 *
 * The open tool tabs belong to Dockview; `openPanelIds` / `activePanelId` are
 * a READ-ONLY mirror the workbench controller refreshes from Dockview's
 * events, so the launcher and the shortcuts can subscribe without touching
 * Dockview. Only `components/workbench/workbench-controller.ts` writes them.
 * `shownByView` is whether each composed view shows its workbench; `enabled`
 * whether the desktop layout is mounted.
 */
interface WorkbenchState {
  openPanelIds: readonly string[];
  activePanelId: string | null;
  shownByView: Readonly<Record<string, boolean>>;
  /** The desktop layout is mounted and owns the workbench tools (the mobile layout does not). */
  enabled: boolean;
}

export const useWorkbenchStore = create<WorkbenchState>(() => ({
  openPanelIds: [],
  activePanelId: null,
  shownByView: {},
  enabled: false,
}));
