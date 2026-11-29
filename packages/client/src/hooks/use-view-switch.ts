import { useCallback } from 'react';
import { useLocation } from 'react-router-dom';

import { useActiveView } from '@/hooks/use-active-view';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { VIEW_SWITCH_STATE } from '@/hooks/use-view-workspaces';
import { LEFT_VIEW_ROUTES, withLeftView } from '@/lib/left-view';
import { scopedViewPath } from '@/lib/project-scope';
import * as variant from '@/lib/thread-variant';
import { buildPath } from '@/lib/url';
import { withoutTestsView } from '@/lib/views/registry';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';
import { useThreadHistoryStore } from '@/stores/thread-history-store';
import { useUIStore } from '@/stores/ui-store';

/** The views the view switcher (the global sidebar) opens. */
export type SwitchableView =
  | 'threads'
  | 'grid'
  | 'kanban'
  | 'factory'
  | 'inbox'
  | 'tests'
  | 'analytics'
  | 'workflows';

/**
 * Where the thread list lands from a view with no thread in its URL (a board
 * filling the window, the grid, a single view): the thread that was open
 * before, so the center is not left empty.
 */
function pathBehindThreadlessView(): string {
  const last = useThreadHistoryStore.getState().past.at(-1);
  if (!last) return '/';
  return variant.getThreadRoute({
    id: last.threadId,
    projectId: last.projectId,
    isScratch: last.isScratch,
  });
}

export interface ViewSwitch {
  /** The view the switcher shows as current, if it lists it. */
  active: SwitchableView | null;
  open: (view: SwitchableView) => void;
}

/**
 * Opens a view from the view switcher, through its URL, so back undoes it.
 * Every navigation carries `VIEW_SWITCH_STATE`: the view it opens is restored
 * as the user left it (openspec `composed-views`). Choosing the active view
 * does nothing, so no entry toggles: the tests are left by choosing another view.
 *
 * The grid's open flag is set in the same click as the URL: the route sync
 * would only set it after a render in which the URL (`/grid`, no thread) and
 * the flag (closed) disagree, and in that render the app follows no thread.
 */
export function useViewSwitch(): ViewSwitch {
  const navigate = useStableNavigate();
  const { pathname, search } = useLocation();
  const activeView = useActiveView();
  const id = activeView.def.id;
  // The tests fill the window over the view they opened from: they are the active view.
  const active: SwitchableView | null = activeView.testsInCenter
    ? 'tests'
    : id === 'threads' ||
        id === 'grid' ||
        id === 'kanban' ||
        id === 'factory' ||
        id === 'inbox' ||
        id === 'analytics' ||
        id === 'workflows'
      ? id
      : null;
  const threadInUrl = activeView.def.kind === 'composed' && !activeView.boardFillsWindow;

  const open = useCallback(
    (view: SwitchableView) => {
      if (view === active) return;
      const ui = useUIStore.getState();
      const { projectId, projectIds } = useSidebarProjectStore.getState();
      const go = (path: string) => navigate(path, { state: VIEW_SWITCH_STATE });
      if (view === 'tests') {
        // Named by `?panel=tests`, so back leaves it. It fills the window over
        // the thread list: from another view, over the thread that was open before.
        const [path = '/', query = ''] = (
          active === 'threads' ? `${pathname}${search}` : buildPath(pathBehindThreadlessView())
        ).split('?');
        const params = new URLSearchParams(query);
        params.set('panel', 'tests');
        params.delete('tab');
        params.delete('left');
        if (ui.liveColumnsOpen) ui.setLiveColumnsOpen(false);
        ui.setTestRunnerOpen(true);
        go(`${path}?${params.toString()}`);
        return;
      }
      // Any other view leaves the tests (and their `?panel=tests`, which would reopen them).
      if (ui.testRunnerOpen) ui.setTestRunnerOpen(false);
      if (view === 'grid') {
        ui.setLiveColumnsOpen(true);
        go(buildPath('/grid'));
        return;
      }
      if (ui.liveColumnsOpen) ui.setLiveColumnsOpen(false);
      switch (view) {
        case 'threads':
          // From a thread beside a board, the thread stays and only the board leaves.
          if (threadInUrl && active !== 'grid')
            go(withLeftView(withoutTestsView(`${pathname}${search}`), null));
          else go(buildPath(pathBehindThreadlessView()));
          return;
        case 'kanban':
        case 'factory':
        case 'inbox':
          go(buildPath(scopedViewPath(LEFT_VIEW_ROUTES[view], projectIds)));
          return;
        case 'analytics':
          go(buildPath(scopedViewPath('/analytics', projectIds)));
          return;
        case 'workflows':
          if (projectId) go(buildPath(`/projects/${projectId}/workflows`));
          return;
      }
    },
    [active, navigate, pathname, search, threadInUrl],
  );

  return { active, open };
}
