import { useEffect, useMemo, useRef } from 'react';
import { useLocation } from 'react-router-dom';

import { readProject } from '@/data/projects/read';
import { parseRoute } from '@/hooks/route-parser';
import { useActiveView } from '@/hooks/use-active-view';
import { useRightPaneProjectId } from '@/hooks/use-right-pane-target';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { createClientLogger } from '@/lib/client-logger';
import { metric } from '@/lib/telemetry';
import type { DockId } from '@/lib/tool-panels/registry';
import { buildPath } from '@/lib/url';
import {
  type ComposedViewDef,
  type ComposedViewId,
  type ViewDef,
  withoutTestsView,
} from '@/lib/views/registry';
import {
  locationBelongsToView,
  planViewEntry,
  restoredLocation,
  unacceptedDocks,
  type ViewWorkspace,
} from '@/lib/views/workspace-plan';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';
import { useDesktopPanelStore } from '@/stores/desktop-panel-store';
import { closeDock, openDock, type DockScope } from '@/stores/dock-state';
import { useFilesPanelStore } from '@/stores/files-panel-store';
import { useLanesPanelStore } from '@/stores/lanes-panel-store';
import { useTerminalStore } from '@/stores/terminal-store';
import { useUIStore } from '@/stores/ui-store';
import { savedWorkspace, useViewWorkspacesStore } from '@/stores/view-workspaces';

const log = createClientLogger('view-workspaces');

/** Navigation state the view switcher sets, so the view it opens is restored. */
export const VIEW_SWITCH_STATE = { viewSwitch: true } as const;

/** The router state a navigation may carry; only the switcher sets `viewSwitch`. */
interface ViewNavigationState {
  viewSwitch?: boolean;
}

function isViewSwitch(state: ViewNavigationState | null | undefined): boolean {
  return state?.viewSwitch === true;
}

/** Where each composed view starts when its saved location no longer resolves. */
const HOME_ROUTES: Record<ComposedViewId, string> = {
  threads: '/',
  grid: '/threads',
  inbox: '/inbox',
  kanban: '/kanban',
  factory: '/factory',
};

/** A saved location whose project is gone falls back to the view's home route. */
function restorableLocation(view: ComposedViewId, location: string): string {
  const pathname = location.split('?')[0] ?? location;
  const { projectId } = parseRoute(pathname);
  if (projectId && !readProject(projectId)) return buildPath(HOME_ROUTES[view]);
  return location;
}

/** The docks open now, reactively, in catalog order. */
function useOpenDocks(scope: DockScope): DockId[] {
  const right = useUIStore((s) => s.openPanels.right);
  const lanes = useLanesPanelStore((s) => s.open);
  const files = useFilesPanelStore((s) => s.open);
  const tests = useUIStore((s) => s.testRunnerOpen);
  const terminal = useTerminalStore((s) =>
    scope.projectId ? (s.panelVisibleByProject[scope.projectId] ?? false) : false,
  );
  const browser = useBrowserPanelStore((s) => s.open);
  const desktop = useDesktopPanelStore((s) => s.open);
  return useMemo(() => {
    const open: DockId[] = [];
    if (right) open.push(right);
    if (lanes) open.push('lanes');
    if (files) open.push('files');
    if (tests) open.push('tests');
    if (terminal) open.push('terminal');
    if (browser) open.push('browser');
    if (desktop) open.push('desktop');
    return open;
  }, [right, lanes, files, tests, terminal, browser, desktop]);
}

/**
 * Each composed view keeps its own workspace (openspec `composed-views`):
 * while a view is shown its location, open docks and review sub-tab are saved;
 * on entering a view, `planViewEntry` decides whether to restore it or let the
 * URL win, and a dock the view does not accept is closed whenever it opens.
 *
 * A composed view counts as entered only once the URL is its own
 * (`locationBelongsToView`). A single view's flag is set by the route sync
 * after the render of its URL, and in that render the view resolves to the
 * thread list at a URL that is not the thread list's: it is not a visit.
 */
export function useViewWorkspaces(): void {
  const view = useActiveView();
  const location = useLocation();
  const navigate = useStableNavigate();
  const projectId = useRightPaneProjectId();
  const scope = useMemo(() => ({ projectId }), [projectId]);
  const open = useOpenDocks(scope);
  const reviewSubTab = useUIStore((s) => s.reviewSubTab);
  const save = useViewWorkspacesStore((s) => s.save);
  const here = `${location.pathname}${location.search}`;

  const committed = useRef<ViewDef | null>(null);
  const navigationState: ViewNavigationState | null = location.state;

  useEffect(() => {
    const current = committed.current;
    if (current && current.id === view.def.id) {
      if (view.def.kind === 'composed') {
        keepWorkspace({ def: view.def, here, open, scope, reviewSubTab, save });
      }
      return;
    }
    const to = view.def;
    if (to.kind === 'composed' && !locationBelongsToView(to.id, here)) return;
    committed.current = to;
    if (to.kind !== 'composed') return;
    const plan = planViewEntry({
      from: current,
      to,
      saved: usableWorkspace(to.id),
      fromSwitcher: isViewSwitch(navigationState),
      atHome: !parseRoute(location.pathname).threadId,
      location: here,
      open,
    });
    applyEntryPlan({ from: current, to, plan, scope, navigate });
  }, [view, here, open, scope, reviewSubTab, save, navigate, navigationState, location.pathname]);
}

type SaveWorkspace = ReturnType<typeof useViewWorkspacesStore.getState>['save'];

/**
 * While a composed view is shown: close the docks it does not accept, and save
 * its location, open docks and review sub-tab.
 */
function keepWorkspace({
  def,
  here,
  open,
  scope,
  reviewSubTab,
  save,
}: {
  def: ComposedViewDef;
  here: string;
  open: DockId[];
  scope: DockScope;
  reviewSubTab: Parameters<SaveWorkspace>[1]['reviewSubTab'];
  save: SaveWorkspace;
}): void {
  // A dock the view does not accept never stays open (a link, a shortcut).
  const refused = unacceptedDocks(def, open);
  for (const dock of refused) closeDock(dock, scope);
  // The URL of the view being entered, before its flag is set: not ours.
  if (!locationBelongsToView(def.id, here)) return;
  // The tests are a view of their own, opened from the tool rail:
  // the view under them does not keep them.
  save(def.id, {
    location: withoutTestsView(here),
    docks: open.filter((dock) => dock !== 'tests' && !refused.includes(dock)),
    reviewSubTab,
    defaults: def.defaultDocks,
  });
}

/** Entering a composed view: carry out what `planViewEntry` decided. */
function applyEntryPlan({
  from,
  to,
  plan,
  scope,
  navigate,
}: {
  from: ViewDef | null;
  to: ComposedViewDef;
  plan: ReturnType<typeof planViewEntry>;
  scope: DockScope;
  navigate: ReturnType<typeof useStableNavigate>;
}): void {
  if (plan.navigateTo) navigate(restorableLocation(to.id, plan.navigateTo), { replace: true });
  for (const dock of plan.closeDocks) closeDock(dock, scope);
  for (const dock of plan.openDocks) openDock(dock, scope);
  if (plan.reviewSubTab) useUIStore.getState().setReviewSubTab(plan.reviewSubTab);
  metric('view.entered', 1, {
    type: 'sum',
    attributes: {
      view: to.id,
      restored: String(!!plan.navigateTo || plan.openDocks.length > 0),
    },
  });
  log.debug('view entered', { from: from?.id ?? null, to: to.id, plan });
}

/** A view's saved workspace, unless its location is not the view's (saved by an older build). */
function usableWorkspace(id: ComposedViewId): ViewWorkspace | undefined {
  const saved = savedWorkspace(id);
  return saved && locationBelongsToView(id, saved.location) ? saved : undefined;
}

/**
 * Where the view switcher opens `view`, whose own route is `path`: where the
 * view was left, when that may come back (`restoredLocation`). One navigation,
 * decided before it happens.
 */
export function switcherDestination(view: ViewDef, path: string): string {
  if (view.kind !== 'composed') return path;
  const back = restoredLocation(view, usableWorkspace(view.id), path);
  return back ? restorableLocation(view.id, back) : path;
}
