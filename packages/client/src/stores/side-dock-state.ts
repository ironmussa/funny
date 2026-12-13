import type { ToolId } from '@/lib/tool-panels/registry';
import { useTerminalStore } from '@/stores/terminal-store';
import { useUIStore } from '@/stores/ui-store';

/**
 * The open state of the tools that are not workbench tabs yet (openspec
 * `unified-tool-workbench`): the terminal per project in `terminal-store` and
 * the test runner in `ui-store`.
 * Each adapter calls its store's own actions. `dock-state` and the workbench
 * controller's legacy backend both read them.
 */

/** What a tool's state depends on: the project the tools act on. */
export interface DockScope {
  projectId: string | null;
}

/** The tools that still keep their open state in their own store. */
type SideToolId = Extract<ToolId, 'tests' | 'terminal'>;

interface DockStateAdapter {
  isOpen: (id: SideToolId, scope: DockScope) => boolean;
  open: (id: SideToolId, scope: DockScope) => void;
  close: (id: SideToolId, scope: DockScope) => void;
}

const SIDE_DOCK_ADAPTERS: Readonly<Record<SideToolId, DockStateAdapter>> = {
  tests: {
    isOpen: () => useUIStore.getState().testRunnerOpen,
    open: () => {
      const ui = useUIStore.getState();
      if (!ui.testRunnerOpen) ui.setTestRunnerOpen(true);
    },
    close: () => {
      const ui = useUIStore.getState();
      if (ui.testRunnerOpen) ui.setTestRunnerOpen(false);
    },
  },
  terminal: {
    isOpen: (_id, { projectId }) =>
      !!projectId && (useTerminalStore.getState().panelVisibleByProject[projectId] ?? false),
    // Restoring shows the project's existing terminals; it never starts a new shell.
    open: (_id, { projectId }) => {
      if (!projectId) return;
      const term = useTerminalStore.getState();
      const hasTabs = term.tabs.some((tab) => tab.projectId === projectId);
      if (hasTabs && !term.panelVisibleByProject[projectId]) term.setPanelVisible(projectId, true);
    },
    close: (_id, { projectId }) => {
      if (!projectId) return;
      const term = useTerminalStore.getState();
      if (term.panelVisibleByProject[projectId]) term.setPanelVisible(projectId, false);
    },
  },
};

/** Whether `id` keeps its open state in its own store. */
function isSideTool(id: ToolId): id is SideToolId {
  return id === 'tests' || id === 'terminal';
}

export function isSideDockOpen(id: ToolId, scope: DockScope): boolean {
  return isSideTool(id) && SIDE_DOCK_ADAPTERS[id].isOpen(id, scope);
}

export function openSideDock(id: ToolId, scope: DockScope): void {
  if (isSideTool(id)) SIDE_DOCK_ADAPTERS[id].open(id, scope);
}

export function closeSideDock(id: ToolId, scope: DockScope): void {
  if (isSideTool(id)) SIDE_DOCK_ADAPTERS[id].close(id, scope);
}
