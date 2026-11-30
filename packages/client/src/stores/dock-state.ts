import {
  TOOL_DOCKS,
  type DockId,
  type DockOwner,
  findToolDock,
  isRightToolPanelId,
} from '@/lib/tool-panels/registry';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';
import { useDesktopPanelStore } from '@/stores/desktop-panel-store';
import { useFilesPanelStore } from '@/stores/files-panel-store';
import { useLanesPanelStore } from '@/stores/lanes-panel-store';
import { useTerminalStore } from '@/stores/terminal-store';
import { useUIStore } from '@/stores/ui-store';

/**
 * One way to read, open and close every tool dock (openspec `composed-views`),
 * whatever store keeps its open state: the right panels in `ui-store`, the
 * terminal per project in `terminal-store`, the browser per session in
 * `browser-panel-store`, the factory's lanes in `lanes-panel-store`, the
 * files in `files-panel-store`, the desktop in
 * `desktop-panel-store`, the tests in
 * `ui-store`. Nothing moves: each adapter
 * calls its store's own actions.
 */

/** What a dock's state depends on: the project the tools act on. */
export interface DockScope {
  projectId: string | null;
}

interface DockStateAdapter {
  isOpen: (id: DockId, scope: DockScope) => boolean;
  open: (id: DockId, scope: DockScope) => void;
  close: (id: DockId, scope: DockScope) => void;
}

const ADAPTERS: Record<DockOwner, DockStateAdapter> = {
  panels: {
    isOpen: (id) => useUIStore.getState().openPanels.right === id,
    open: (id) => {
      const ui = useUIStore.getState();
      if (isRightToolPanelId(id) && ui.openPanels.right !== id) ui.openPanel(id);
    },
    close: (id) => {
      const ui = useUIStore.getState();
      if (ui.openPanels.right === id) ui.closeRightPanel();
    },
  },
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
  browser: {
    isOpen: () => useBrowserPanelStore.getState().open,
    open: () => {
      const browser = useBrowserPanelStore.getState();
      if (!browser.open) browser.togglePanel();
    },
    close: () => {
      const browser = useBrowserPanelStore.getState();
      if (browser.open) browser.closePanel();
    },
  },
  lanes: {
    isOpen: () => useLanesPanelStore.getState().open,
    open: () => useLanesPanelStore.getState().setOpen(true),
    close: () => useLanesPanelStore.getState().setOpen(false),
  },
  files: {
    isOpen: () => useFilesPanelStore.getState().open,
    open: () => useFilesPanelStore.getState().setOpen(true),
    close: () => useFilesPanelStore.getState().setOpen(false),
  },
  desktop: {
    isOpen: () => useDesktopPanelStore.getState().open,
    open: () => useDesktopPanelStore.getState().setOpen(true),
    close: () => useDesktopPanelStore.getState().setOpen(false),
  },
};

function adapterFor(id: DockId): DockStateAdapter | undefined {
  const dock = findToolDock(id);
  return dock ? ADAPTERS[dock.owner] : undefined;
}

export function isDockOpen(id: DockId, scope: DockScope): boolean {
  return adapterFor(id)?.isOpen(id, scope) ?? false;
}

export function openDock(id: DockId, scope: DockScope): void {
  adapterFor(id)?.open(id, scope);
}

export function closeDock(id: DockId, scope: DockScope): void {
  adapterFor(id)?.close(id, scope);
}

/** The docks open now, in catalog order. */
export function openDocks(scope: DockScope): DockId[] {
  return TOOL_DOCKS.filter((d) => ADAPTERS[d.owner].isOpen(d.id, scope)).map((d) => d.id);
}
