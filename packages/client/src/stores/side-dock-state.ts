import { type DockId, type DockOwner, findToolDock } from '@/lib/tool-panels/registry';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';
import { useDesktopPanelStore } from '@/stores/desktop-panel-store';
import { useFilesPanelStore } from '@/stores/files-panel-store';
import { useLanesPanelStore } from '@/stores/lanes-panel-store';
import { useTerminalStore } from '@/stores/terminal-store';
import { useUIStore } from '@/stores/ui-store';

/**
 * The open state of the docks that are not right panels yet (openspec
 * `composed-views`, `unified-tool-workbench`): the terminal per project in
 * `terminal-store`, the browser per session in `browser-panel-store`, the
 * factory's lanes, the files and the desktop in their stores, the tests in
 * `ui-store`. Each adapter calls its store's own actions. `dock-state` and the
 * workbench controller's legacy backend both read them.
 */

/** What a dock's state depends on: the project the tools act on. */
export interface DockScope {
  projectId: string | null;
}

export interface DockStateAdapter {
  isOpen: (id: DockId, scope: DockScope) => boolean;
  open: (id: DockId, scope: DockScope) => void;
  close: (id: DockId, scope: DockScope) => void;
}

export const SIDE_DOCK_ADAPTERS: Readonly<Record<Exclude<DockOwner, 'panels'>, DockStateAdapter>> =
  {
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
        if (hasTabs && !term.panelVisibleByProject[projectId])
          term.setPanelVisible(projectId, true);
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

function sideAdapterFor(id: DockId): DockStateAdapter | undefined {
  const owner = findToolDock(id)?.owner;
  return owner && owner !== 'panels' ? SIDE_DOCK_ADAPTERS[owner] : undefined;
}

export function isSideDockOpen(id: DockId, scope: DockScope): boolean {
  return sideAdapterFor(id)?.isOpen(id, scope) ?? false;
}

export function openSideDock(id: DockId, scope: DockScope): void {
  sideAdapterFor(id)?.open(id, scope);
}

export function closeSideDock(id: DockId, scope: DockScope): void {
  sideAdapterFor(id)?.close(id, scope);
}
