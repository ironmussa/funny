import {
  closeTool,
  isToolOpen,
  isWorkbenchTool,
  openTool,
} from '@/components/workbench/workbench-controller';
import { TOOLS, type ToolId } from '@/lib/tool-panels/registry';
import {
  type DockScope,
  closeSideDock,
  isSideDockOpen,
  openSideDock,
} from '@/stores/side-dock-state';

export type { DockScope };

/**
 * One way to read, open and close every tool for the view workspaces
 * (openspec `composed-views`, `unified-tool-workbench`): a workbench tab
 * through the workbench controller, the terminal, the browser and the test
 * runner through their own stores (`side-dock-state`).
 */

export function isDockOpen(id: ToolId, scope: DockScope): boolean {
  return isWorkbenchTool(id) ? isToolOpen(id) : isSideDockOpen(id, scope);
}

export function openDock(id: ToolId, scope: DockScope): void {
  if (isWorkbenchTool(id)) openTool(id, { projectId: scope.projectId });
  else openSideDock(id, scope);
}

export function closeDock(id: ToolId, scope: DockScope): void {
  if (isWorkbenchTool(id)) closeTool(id, { projectId: scope.projectId });
  else closeSideDock(id, scope);
}

/** The tools open now, in catalog order. */
export function openDocks(scope: DockScope): ToolId[] {
  return TOOLS.filter((tool) => isDockOpen(tool.id, scope)).map((tool) => tool.id);
}
