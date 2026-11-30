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

/**
 * The tests' location: `?panel=tests` over `threadsLocation`, the thread list's
 * current one, or (null: from another view) over the thread that was open before.
 */
function testsViewPath(threadsLocation: string | null): string {
  const [path = '/', query = ''] = (threadsLocation ?? buildPath(pathBehindThreadlessView())).split(
    '?',
  );
  const params = new URLSearchParams(query);
  params.set('panel', 'tests');
  params.delete('tab');
  params.delete('left');
  return `${path}?${params.toString()}`;
}

interface ViewPathContext {
  /** The current location when it names a thread the threads view keeps (null: none). */
  threadLocation: string | null;
  projectId: string | null;
  projectIds: readonly string[];
}

/** Where a view other than the tests and the grid opens (null: it cannot open now). */
function pathOfView(
  view: Exclude<SwitchableView, 'tests' | 'grid'>,
  { threadLocation, projectId, projectIds }: ViewPathContext,
): string | null {
  switch (view) {
    case 'threads':
      return threadLocation
        ? withLeftView(withoutTestsView(threadLocation), null)
        : buildPath(pathBehindThreadlessView());
    case 'kanban':
    case 'factory':
    case 'inbox':
      return buildPath(scopedViewPath(LEFT_VIEW_ROUTES[view], projectIds));
    case 'analytics':
      return buildPath(scopedViewPath('/analytics', projectIds));
    case 'workflows':
      return projectId ? buildPath(`/projects/${projectId}/workflows`) : null;
  }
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
        if (ui.liveColumnsOpen) ui.setLiveColumnsOpen(false);
        ui.setTestRunnerOpen(true);
        go(testsViewPath(active === 'threads' ? `${pathname}${search}` : null));
        return;
      }
      // Any other view leaves the tests (and their `?panel=tests`, which would reopen them).
      if (ui.testRunnerOpen) ui.setTestRunnerOpen(false);
      if (view === 'grid') {
        ui.setLiveColumnsOpen(true);
        go(buildPath('/threads'));
        return;
      }
      if (ui.liveColumnsOpen) ui.setLiveColumnsOpen(false);
      // From a thread beside a board, the thread stays and only the board leaves.
      const threadLocation = threadInUrl && active !== 'grid' ? `${pathname}${search}` : null;
      const path = pathOfView(view, { threadLocation, projectId, projectIds });
      if (path !== null) go(path);
    },
    [active, navigate, pathname, search, threadInUrl],
  );

  return { active, open };
}
