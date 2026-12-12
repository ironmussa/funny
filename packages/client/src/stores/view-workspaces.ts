import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { type ToolId, findTool, toolForReviewTab } from '@/lib/tool-panels/registry';
import type { ComposedViewId } from '@/lib/views/registry';
import type { ViewWorkspace, ViewWorkspaces } from '@/lib/views/workspace-plan';

/**
 * The saved workspace of each composed view (openspec `composed-views`):
 * location and open tools when the user left it. Persisted on this device so
 * it survives a reload.
 */
export const VIEW_WORKSPACES_KEY = 'views.workspaces.v1';

interface ViewWorkspacesState {
  workspaces: ViewWorkspaces;
  save: (id: ComposedViewId, workspace: ViewWorkspace) => void;
}

const sameDocks = (a: readonly string[] = [], b: readonly string[] = []) =>
  a.length === b.length && a.every((d, i) => d === b[i]);

const sameWorkspace = (a: ViewWorkspace | undefined, b: ViewWorkspace) =>
  !!a &&
  a.location === b.location &&
  a.activeTool === b.activeTool &&
  a.shown === b.shown &&
  sameDocks(a.tools, b.tools) &&
  sameDocks(a.defaults, b.defaults);

export const useViewWorkspacesStore = create<ViewWorkspacesState>()(
  persist(
    (set, get) => ({
      workspaces: {},
      save: (id, workspace) => {
        if (sameWorkspace(get().workspaces[id], workspace)) return;
        set((s) => ({ workspaces: { ...s.workspaces, [id]: workspace } }));
      },
    }),
    {
      name: VIEW_WORKSPACES_KEY,
      partialize: (state) => ({ workspaces: state.workspaces }),
    },
  ),
);

/** A workspace as an older build stored it: open docks and a review sub-tab. */
interface StoredWorkspace {
  location: string;
  tools?: readonly string[];
  activeTool?: string;
  shown?: boolean;
  docks?: readonly string[];
  reviewSubTab?: string;
  defaults?: readonly string[];
}

/**
 * The tools an older build's docks became (openspec `unified-tool-workbench`):
 * the review group opens the sub-tab it was on (or Changes), the GitHub group
 * Pull Requests (or its sub-tab), every other dock its own tool.
 */
function toolsOfDocks(docks: readonly string[], reviewSubTab: string | undefined): ToolId[] {
  const subTabTool = toolForReviewTab(reviewSubTab);
  return docks.flatMap((dock): ToolId[] => {
    if (dock === 'review') {
      return [subTabTool && subTabTool.group === 'git' ? subTabTool.id : 'changes'];
    }
    if (dock === 'github') {
      return [subTabTool && subTabTool.group === 'github' ? subTabTool.id : 'prs'];
    }
    const tool = findTool(dock);
    return tool ? [tool.id] : [];
  });
}

const knownTools = (ids: readonly string[] = []): ToolId[] =>
  ids.flatMap((id) => {
    const tool = findTool(id);
    return tool ? [tool.id] : [];
  });

/**
 * The saved workspace of a view, as far as this build still understands it: a
 * location inside the app, and only the tools the catalog still has. A
 * workspace saved before the workbench lists docks; they map onto tools.
 */
export function savedWorkspace(id: ComposedViewId): ViewWorkspace | undefined {
  // SAFETY: persisted data from this or an older build, checked field by field below.
  const ws = useViewWorkspacesStore.getState().workspaces[id] as StoredWorkspace | undefined;
  if (!ws?.location.startsWith('/')) return undefined;
  const tools = ws.tools ? knownTools(ws.tools) : toolsOfDocks(ws.docks ?? [], ws.reviewSubTab);
  const workspace: ViewWorkspace = { location: ws.location, tools };
  const activeTool = ws.activeTool ? findTool(ws.activeTool)?.id : undefined;
  if (activeTool) workspace.activeTool = activeTool;
  if (ws.shown === true || ws.shown === false) workspace.shown = ws.shown;
  if (ws.defaults)
    workspace.defaults = ws.tools ? knownTools(ws.defaults) : toolsOfDocks(ws.defaults, undefined);
  return workspace;
}
