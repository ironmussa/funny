import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

import { projectsOf, scopedViewOf, showsScope } from '@/lib/project-scope';
import { findToolPanel } from '@/lib/tool-panels/registry';
import { useFilesPanelStore } from '@/stores/files-panel-store';
import { useLanesPanelStore } from '@/stores/lanes-panel-store';
import { useProjectStore } from '@/stores/project-store';
import { getSelectingThreadId, useThreadStore } from '@/stores/thread-store';
import { useUIStore, type ReviewSubTab } from '@/stores/ui-store';

import type { ParsedRoute } from './route-parser';

type UIState = ReturnType<typeof useUIStore.getState>;

function isOverlayActive(parsed: ParsedRoute): boolean {
  return Boolean(
    parsed.preferencesPage ||
    parsed.settingsPage ||
    parsed.inbox ||
    parsed.analytics ||
    parsed.workflowsProjectId ||
    parsed.liveColumns ||
    parsed.addProject ||
    parsed.scratchNew ||
    parsed.globalSearch ||
    parsed.designId ||
    parsed.designsList ||
    parsed.externalClaudeSessionId,
  );
}

/**
 * `?panel=<id>` opens a registered tool panel; `?panel=tests` the test runner
 * view, `?panel=files` the Files dock, `?panel=lanes` the Factory lanes dock.
 * Exported for tests.
 */
export function syncPanelParam(search: string, ui: UIState) {
  const panelParam = new URLSearchParams(search).get('panel');
  if (panelParam === 'tests') {
    if (!ui.testRunnerOpen) ui.setTestRunnerOpen(true);
    return;
  }
  if (panelParam === 'files') {
    useFilesPanelStore.getState().setOpen(true);
    return;
  }
  if (panelParam === 'lanes') {
    useLanesPanelStore.getState().setOpen(true);
    return;
  }
  const panel = findToolPanel(panelParam);
  if (panel?.urlParam && ui.openPanels[panel.location] !== panel.id) ui.openPanel(panel.id);
}

const VALID_TABS: ReviewSubTab[] = ['changes', 'graph', 'stash', 'worktrees', 'prs', 'issues'];

export function syncTabParam(search: string, ui: UIState) {
  const rawTab = new URLSearchParams(search).get('tab');
  const tabParam = VALID_TABS.find((tab) => tab === rawTab);
  if (!tabParam || tabParam === ui.reviewSubTab) return;
  ui.setReviewSubTab(tabParam);
  if (ui.openPanels.right !== 'review') {
    ui.openPanel('review');
  }
}

function applyThreadRoute(parsed: ParsedRoute, search: string) {
  const ts = useThreadStore.getState();
  const ps = useProjectStore.getState();
  const ui = useUIStore.getState();
  const threadId = parsed.threadId!;
  const alreadyLoading = getSelectingThreadId() === threadId;
  const needsSelect =
    !alreadyLoading &&
    (threadId !== ts.selectedThreadId || !ts.activeThread || ts.activeThread.id !== threadId);
  if (needsSelect) ts.selectThread(threadId);
  if (parsed.projectId && parsed.projectId !== ps.selectedProjectId) {
    ps.selectProject(parsed.projectId);
  }
  syncPanelParam(search, ui);
  syncTabParam(search, ui);
}

function applyProjectRoute(parsed: ParsedRoute, search: string) {
  const ts = useThreadStore.getState();
  const ps = useProjectStore.getState();
  const ui = useUIStore.getState();
  if (ts.selectedThreadId) ts.selectThread(null);
  if (parsed.projectId !== ps.selectedProjectId) {
    ps.selectProject(parsed.projectId);
  }
  syncPanelParam(search, ui);
}

function applyRootRoute() {
  const ts = useThreadStore.getState();
  const ps = useProjectStore.getState();
  if (ts.selectedThreadId != null) ts.selectThread(null);
  if (ps.selectedProjectId != null) ps.selectProject(null);
}

function applyProjectOverlayRoute(parsed: ParsedRoute) {
  const ps = useProjectStore.getState();
  // A scoped view with none or several projects picked selects none; a page
  // that is not about projects (preferences, the grid) leaves the selection.
  if (!parsed.projectId) {
    if (scopedViewOf(parsed) && ps.selectedProjectId != null) ps.selectProject(null);
    return;
  }
  if (parsed.projectId !== ps.selectedProjectId) {
    ps.selectProject(parsed.projectId);
  }
}

/**
 * A scoped view (`/kanban?projects=<id>`) or the threads start page
 * (`/?projects=<id>`) narrowed to ONE project is that project's: the tool docks
 * beside it (issues, pull requests, files, terminal) show it, and the start
 * page opens its compose form instead of asking for a project the selector
 * already shows. With none or several picked no project is selected.
 */
function withScopeProject(parsed: ParsedRoute, search: string): ParsedRoute {
  if (parsed.projectId !== null) return parsed;
  const startPage = showsScope(parsed) && !parsed.liveColumns;
  if (!scopedViewOf(parsed) && !startPage) return parsed;
  const picked = projectsOf(search);
  return picked.length === 1 ? { ...parsed, projectId: picked[0]! } : parsed;
}

export function useThreadProjectSync(initialized: boolean, route: ParsedRoute) {
  const location = useLocation();

  useEffect(() => {
    if (!initialized) return;
    const parsed = withScopeProject(route, location.search);
    if (parsed.threadId) {
      applyThreadRoute(parsed, location.search);
      return;
    }
    if (parsed.externalClaudeSessionId) {
      applyRootRoute();
      return;
    }
    if (isOverlayActive(parsed)) {
      applyProjectOverlayRoute(parsed);
      return;
    }
    if (parsed.projectId) {
      applyProjectRoute(parsed, location.search);
      return;
    }
    applyRootRoute();
  }, [initialized, route, location.search]);
}
