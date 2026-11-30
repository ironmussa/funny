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
import { type ComposedViewId, type ViewDef, withoutTestsView } from '@/lib/views/registry';
import { locationBelongsToView, planViewEntry, unacceptedDocks } from '@/lib/views/workspace-plan';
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
 * A view change is committed one task later, once the route sync has set the
 * view flags for the new URL: the render in between (a URL that names a view
 * whose flag is not set yet) would otherwise count as a visit to another view.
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
      if (view.def.kind !== 'composed') return;
      // A dock the view does not accept never stays open (a link, a shortcut).
      const refused = unacceptedDocks(view.def, open);
      for (const dock of refused) closeDock(dock, scope);
      // The URL of the view being entered, before its flag is set: not ours.
      if (!locationBelongsToView(view.def.id, here)) return;
      // The tests are a view of their own, opened from the tool rail:
      // the view under them does not keep them.
      save(view.def.id, {
        location: withoutTestsView(here),
        docks: open.filter((dock) => dock !== 'tests' && !refused.includes(dock)),
        reviewSubTab,
        defaults: view.def.defaultDocks,
      });
      return;
    }
    // The effect re-runs (and this timer is replaced) on every change until the
    // view settles, so the timer always sees the latest render's values.
    const timer = setTimeout(() => {
      const from = committed.current;
      if (from?.id === view.def.id) return;
      committed.current = view.def;
      const to = view.def;
      if (to.kind !== 'composed') return;
      // A location saved by an older build in the race above is not restored.
      const saved = savedWorkspace(to.id);
      const plan = planViewEntry({
        from,
        to,
        saved: saved && locationBelongsToView(to.id, saved.location) ? saved : undefined,
        fromSwitcher: isViewSwitch(navigationState),
        atHome: !parseRoute(location.pathname).threadId,
        location: here,
        open,
      });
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
    }, 0);
    return () => clearTimeout(timer);
  }, [view, here, open, scope, reviewSubTab, save, navigate, navigationState, location.pathname]);
}
