import { useEffect, useMemo, useRef } from 'react';
import { useLocation } from 'react-router-dom';

import {
  isWorkbenchTool,
  openTool,
  setWorkbenchShown,
  toolOfPanelId,
} from '@/components/workbench/workbench-controller';
import { readProject } from '@/data/projects/read';
import { parseRoute } from '@/hooks/route-parser';
import { useActiveView } from '@/hooks/use-active-view';
import { useRightPaneProjectId } from '@/hooks/use-right-pane-target';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { createClientLogger } from '@/lib/client-logger';
import { metric } from '@/lib/telemetry';
import type { ToolId } from '@/lib/tool-panels/registry';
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
  unacceptedTools,
  type ViewWorkspace,
} from '@/lib/views/workspace-plan';
import { closeDock, openDock, type DockScope } from '@/stores/dock-state';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';
import { useTerminalStore } from '@/stores/terminal-store';
import { useUIStore } from '@/stores/ui-store';
import { savedWorkspace, useViewWorkspacesStore } from '@/stores/view-workspaces';
import { useWorkbenchStore } from '@/stores/workbench-store';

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

const isNoOpPlan = (plan: ReturnType<typeof planViewEntry>) =>
  !plan.navigateTo &&
  plan.openTools.length === 0 &&
  plan.closeTools.length === 0 &&
  plan.workbenchShown === undefined;

function restoreWorkbenchFocusAndVisibility(
  plan: ReturnType<typeof planViewEntry>,
  workbenchEnabled: boolean,
): void {
  if (plan.focusTool && isWorkbenchTool(plan.focusTool)) openTool(plan.focusTool);
  if (workbenchEnabled && plan.workbenchShown !== undefined) {
    setWorkbenchShown(plan.workbenchShown);
  }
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

/**
 * The tools open now, reactively, in tab order: the workbench's tabs (any
 * instance of a multi-instance tool counts once) followed by the tools that
 * keep their own open state (terminal, tests).
 */
function useOpenTools(scope: DockScope): ToolId[] {
  const panels = useWorkbenchStore((s) => s.openPanelIds);
  const tests = useUIStore((s) => s.testRunnerOpen);
  const terminal = useTerminalStore((s) =>
    scope.projectId ? (s.panelVisibleByProject[scope.projectId] ?? false) : false,
  );
  return useMemo(() => {
    const ordered: ToolId[] = [];
    const seen = new Set<ToolId>();
    for (const panelId of panels) {
      const tool = toolOfPanelId(panelId);
      if (tool && !seen.has(tool.toolId)) {
        seen.add(tool.toolId);
        ordered.push(tool.toolId);
      }
    }
    if (tests && !seen.has('tests')) ordered.push('tests');
    if (terminal && !seen.has('terminal')) ordered.push('terminal');
    return ordered;
  }, [panels, tests, terminal]);
}

/**
 * Each composed view keeps its own workspace (openspec `composed-views`,
 * `unified-tool-workbench`): while a view is shown its location and open tools
 * are saved; on entering a view, `planViewEntry` decides whether to restore it
 * or let the URL win, and a tool the view does not accept is closed whenever
 * it opens.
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
  const open = useOpenTools(scope);
  const activePanelId = useWorkbenchStore((s) => s.activePanelId);
  const workbenchShown = useWorkbenchStore((s) => s.shown);
  const workbenchEnabled = useWorkbenchStore((s) => s.enabled);
  const activeTool = activePanelId ? toolOfPanelId(activePanelId)?.toolId : undefined;
  const save = useViewWorkspacesStore((s) => s.save);
  const here = `${location.pathname}${location.search}`;

  const committed = useRef<ViewDef | null>(null);
  const navigationState: ViewNavigationState | null = location.state;

  useEffect(() => {
    const current = committed.current;
    if (current && current.id === view.def.id) {
      if (view.def.kind === 'composed') {
        keepWorkspace({
          def: view.def,
          here,
          open,
          activeTool,
          shown: workbenchEnabled ? workbenchShown : undefined,
          scope,
          save,
        });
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
      pickedProjectIds: useSidebarProjectStore.getState().projectIds,
    });
    applyEntryPlan({ from: current, to, plan, scope, navigate, workbenchEnabled });
    // Nothing to restore: the view is where it is, so it is saved as it is now.
    // (A plan that navigates or opens / closes tools re-runs this effect.)
    if (isNoOpPlan(plan)) {
      keepWorkspace({
        def: to,
        here,
        open,
        activeTool,
        shown: workbenchEnabled ? workbenchShown : undefined,
        scope,
        save,
      });
    }
  }, [
    view,
    here,
    open,
    activeTool,
    workbenchShown,
    workbenchEnabled,
    scope,
    save,
    navigate,
    navigationState,
    location.pathname,
  ]);
}

type SaveWorkspace = ReturnType<typeof useViewWorkspacesStore.getState>['save'];

/**
 * While a composed view is shown: close the tools it does not accept, and save
 * its location and open tools.
 */
function keepWorkspace({
  def,
  here,
  open,
  activeTool,
  shown,
  scope,
  save,
}: {
  def: ComposedViewDef;
  here: string;
  open: ToolId[];
  activeTool: ToolId | undefined;
  shown: boolean | undefined;
  scope: DockScope;
  save: SaveWorkspace;
}): void {
  // A tool the view does not accept never stays open (a link, a shortcut).
  const refused = unacceptedTools(def, open);
  const refusedSet = new Set(refused);
  for (const tool of refused) closeDock(tool, scope);
  // The URL of the view being entered, before its flag is set: not ours.
  if (!locationBelongsToView(def.id, here)) return;
  // The tests are a view of their own: the view under them does not keep them.
  const kept = open.filter((tool) => tool !== 'tests' && !refusedSet.has(tool));
  const workspace: ViewWorkspace = {
    location: withoutTestsView(here),
    tools: kept,
    defaults: def.defaultTools,
  };
  if (activeTool && kept.includes(activeTool)) workspace.activeTool = activeTool;
  if (shown !== undefined) workspace.shown = shown;
  save(def.id, workspace);
}

/** Entering a composed view: carry out what `planViewEntry` decided. */
function applyEntryPlan({
  from,
  to,
  plan,
  scope,
  navigate,
  workbenchEnabled,
}: {
  from: ViewDef | null;
  to: ComposedViewDef;
  plan: ReturnType<typeof planViewEntry>;
  scope: DockScope;
  navigate: ReturnType<typeof useStableNavigate>;
  workbenchEnabled: boolean;
}): void {
  if (plan.navigateTo) navigate(restorableLocation(to.id, plan.navigateTo), { replace: true });
  for (const tool of plan.closeTools) closeDock(tool, scope);
  for (const tool of plan.openTools) openDock(tool, scope);
  restoreWorkbenchFocusAndVisibility(plan, workbenchEnabled);
  metric('view.entered', 1, {
    unit: '1',
    type: 'sum',
    attributes: {
      view: to.id,
      restored: String(!!plan.navigateTo || plan.openTools.length > 0),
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
  const back = restoredLocation(
    view,
    usableWorkspace(view.id),
    path,
    useSidebarProjectStore.getState().projectIds,
  );
  return back ? restorableLocation(view.id, back) : path;
}
