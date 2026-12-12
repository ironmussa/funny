import {
  closeTool,
  isToolOpen,
  isWorkbenchTool,
  openTool,
} from '@/components/workbench/workbench-controller';
import {
  REVIEW_TAB_GROUPS,
  TOOL_DOCKS,
  type ToolId,
  type DockId,
  type DockOwner,
  findToolDock,
  isRightToolPanelId,
  isReviewGroupPanel,
  toolForReviewTab,
} from '@/lib/tool-panels/registry';
import {
  type DockScope,
  type DockStateAdapter,
  SIDE_DOCK_ADAPTERS,
} from '@/stores/side-dock-state';
import { useUIStore } from '@/stores/ui-store';

export type { DockScope };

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

/**
 * The workbench tools a right panel became (openspec `unified-tool-workbench`):
 * a review group's git tools, or the panel's own tool. The view workspaces
 * still save right panels; this maps them onto tool tabs.
 */
function panelTools(id: DockId): ToolId[] {
  if (isReviewGroupPanel(id)) {
    return REVIEW_TAB_GROUPS[id].flatMap((tab) => toolForReviewTab(tab)?.id ?? []);
  }
  return id === 'comments' || id === 'activity' ? [id] : [];
}

/** The workbench owns this right panel's tools (the desktop layout is mounted). */
const workbenchOwns = (id: DockId) => panelTools(id).some((tool) => isWorkbenchTool(tool));

const ADAPTERS: Record<DockOwner, DockStateAdapter> = {
  panels: {
    isOpen: (id) =>
      workbenchOwns(id)
        ? panelTools(id).some((tool) => isToolOpen(tool))
        : useUIStore.getState().openPanels.right === id,
    open: (id) => {
      const tools = panelTools(id);
      if (workbenchOwns(id)) {
        if (tools.some((tool) => isToolOpen(tool))) return;
        // The git tool the user looked at last when it is in this group, else the group's first.
        const last = toolForReviewTab(useUIStore.getState().reviewSubTab)?.id;
        const first = last && tools.includes(last) ? last : tools[0];
        if (first) openTool(first);
        return;
      }
      const ui = useUIStore.getState();
      if (isRightToolPanelId(id) && ui.openPanels.right !== id) ui.openPanel(id);
    },
    close: (id) => {
      const tools = panelTools(id);
      if (workbenchOwns(id)) {
        for (const tool of tools) if (isToolOpen(tool)) closeTool(tool);
        return;
      }
      const ui = useUIStore.getState();
      if (ui.openPanels.right === id) ui.closeRightPanel();
    },
  },
  ...SIDE_DOCK_ADAPTERS,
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
