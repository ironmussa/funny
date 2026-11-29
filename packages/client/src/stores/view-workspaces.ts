import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { findToolDock } from '@/lib/tool-panels/registry';
import type { ComposedViewId } from '@/lib/views/registry';
import type { ViewWorkspace, ViewWorkspaces } from '@/lib/views/workspace-plan';

/**
 * The saved workspace of each composed view (openspec `composed-views`):
 * location, open docks and review sub-tab when the user left it. Persisted on
 * this device so it survives a reload.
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
  a.reviewSubTab === b.reviewSubTab &&
  sameDocks(a.docks, b.docks) &&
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

/**
 * The saved workspace of a view, as far as this build still understands it: a
 * location inside the app, and only the docks the catalog still has. Stored
 * data from an older build can name a dock that no longer exists.
 */
export function savedWorkspace(id: ComposedViewId): ViewWorkspace | undefined {
  const ws = useViewWorkspacesStore.getState().workspaces[id];
  if (!ws?.location.startsWith('/')) return undefined;
  return { ...ws, docks: ws.docks.filter((dock) => !!findToolDock(dock)) };
}
