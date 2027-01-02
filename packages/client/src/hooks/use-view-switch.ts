import { useCallback } from 'react';
import { useLocation } from 'react-router-dom';

import { parseRoute } from '@/hooks/route-parser';
import { useActiveView } from '@/hooks/use-active-view';
import { useLeftView } from '@/hooks/use-left-view';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { VIEW_SWITCH_STATE, switcherDestination } from '@/hooks/use-view-workspaces';
import { LEFT_VIEW_ROUTES, withLeftView } from '@/lib/left-view';
import { pickLeavesOutPage, scopedViewPath } from '@/lib/project-scope';
import * as variant from '@/lib/thread-variant';
import { buildPath } from '@/lib/url';
import { viewDef, withoutTestsView } from '@/lib/views/registry';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';
import { useThreadHistoryStore } from '@/stores/thread-history-store';
import { useUIStore } from '@/stores/ui-store';

/** The views the view switcher (the app toolbar) opens. */
export type SwitchableView =
  | 'pulse'
  | 'threads'
  | 'grid'
  | 'kanban'
  | 'factory'
  | 'inbox'
  | 'tests'
  | 'analytics'
  | 'artifacts'
  | 'code-tours'
  | 'workflows';

/**
 * Where the thread list lands from a view with no thread in its URL (a board
 * filling the window, the grid, a single view): the thread that was open
 * before, so the center is not left empty. Not one of a project the pick
 * leaves out: opening it would move the project scope to that project.
 */
function pathBehindThreadlessView(): string {
  const last = useThreadHistoryStore.getState().past.at(-1);
  if (!last) return '/';
  const path = variant.getThreadRoute({
    id: last.threadId,
    projectId: last.projectId,
    isScratch: last.isScratch,
  });
  const { projectIds } = useSidebarProjectStore.getState();
  return pickLeavesOutPage(parseRoute(path), projectIds) ? '/' : path;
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

type PathView = Exclude<SwitchableView, 'tests' | 'grid'>;

/** The views that open at one path, filtered by the project scope. */
const SCOPED_VIEW_PATHS: Record<Exclude<PathView, 'threads' | 'workflows' | 'pulse'>, string> = {
  ...LEFT_VIEW_ROUTES,
  analytics: '/analytics',
  artifacts: '/artifacts',
  'code-tours': '/code-tours',
};

/** Where a view other than the tests and the grid opens. */
function pathOfView(
  view: PathView,
  { threadLocation, projectId, projectIds }: ViewPathContext,
): string {
  if (view === 'pulse') return buildPath('/pulse');
  if (view === 'threads') {
    return threadLocation
      ? withLeftView(withoutTestsView(threadLocation), null)
      : buildPath(pathBehindThreadlessView());
  }
  if (view === 'workflows') {
    // Without one picked project the view asks which one.
    return buildPath(projectId ? `/projects/${projectId}/workflows` : '/workflows');
  }
  return buildPath(scopedViewPath(SCOPED_VIEW_PATHS[view], projectIds));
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
 * The grid is shown by its URL alone (`useGridOpen`): opening or leaving it is
 * the navigation, with no flag to set before or after it.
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
        id === 'artifacts' ||
        id === 'code-tours' ||
        id === 'workflows'
      ? id
      : null;
  const { runId } = useLeftView();
  // A run with no thread is open on the inbox's own route: there is no thread to keep.
  const threadInUrl = activeView.def.kind === 'composed' && !activeView.boardFillsWindow && !runId;

  const open = useCallback(
    (view: SwitchableView) => {
      if (view === active) return;
      const ui = useUIStore.getState();
      const { projectId, projectIds } = useSidebarProjectStore.getState();
      const go = (path: string) => navigate(path, { state: VIEW_SWITCH_STATE });
      if (view === 'tests') {
        // Named by `?panel=tests`, so back leaves it. It fills the window over
        // the thread list: from another view, over the thread that was open before.
        ui.setTestRunnerOpen(true);
        go(testsViewPath(active === 'threads' ? `${pathname}${search}` : null));
        return;
      }
      // Any other view leaves the tests (and their `?panel=tests`, which would reopen them).
      if (ui.testRunnerOpen) ui.setTestRunnerOpen(false);
      if (view === 'grid') {
        go(switcherDestination(viewDef('grid'), buildPath('/threads')));
        return;
      }
      // From a thread beside a board, the thread stays and only the board leaves.
      const threadLocation = threadInUrl && active !== 'grid' ? `${pathname}${search}` : null;
      const path = pathOfView(view, { threadLocation, projectId, projectIds });
      go(switcherDestination(viewDef(view), path));
    },
    [active, navigate, pathname, search, threadInUrl],
  );

  return { active, open };
}
