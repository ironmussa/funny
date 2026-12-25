import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

import { isToolOpen, isWorkbenchTool, openTool } from '@/components/workbench/workbench-controller';
import { projectsOf, scopedViewOf, showsScope } from '@/lib/project-scope';
import { toolForReviewTab, toolForUrlParam } from '@/lib/tool-panels/registry';
import { useProjectStore } from '@/stores/project-store';
import { getSelectingThreadId, useThreadStore } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';

import type { ParsedRoute } from './route-parser';

type UIState = ReturnType<typeof useUIStore.getState>;

function isOverlayActive(parsed: ParsedRoute): boolean {
  return Boolean(
    parsed.preferencesPage ||
    parsed.settingsPage ||
    parsed.inbox ||
    parsed.analytics ||
    parsed.artifacts ||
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
 * `?panel=<tool>` opens a workbench tool (openspec `unified-tool-workbench`):
 * any tool's URL value, plus the legacy `review` (Changes) and `github`
 * (Pull Requests). A tool already open is left as it is, so a later navigation
 * with the same query does not undo the user's own choice. Exported for tests.
 */
export function syncPanelParam(search: string, ui: UIState) {
  const param = new URLSearchParams(search).get('panel');
  const tool = toolForUrlParam(param);
  if (!tool) return;
  // A legacy group value is satisfied by its group being open on any of its tabs.
  if ((param === 'review' || param === 'github') && ui.openPanels.right === param) return;
  // On the desktop workbench, openTool is idempotent when already shown & active,
  // and reveals a hidden workbench or focuses a background tab when needed.
  if (isWorkbenchTool(tool.id)) {
    openTool(tool.id);
    return;
  }
  if (isToolOpen(tool.id)) return;
  openTool(tool.id);
}

/** `?tab=<review sub-tab>` (legacy links) opens the tool that sub-tab became. */
export function syncTabParam(search: string, ui: UIState) {
  const tool = toolForReviewTab(new URLSearchParams(search).get('tab'));
  if (!tool || tool.legacyReviewTab === ui.reviewSubTab) return;
  openTool(tool.id);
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
  else if (!alreadyLoading) void ts.refreshIfStale(threadId);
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

function applyProjectOverlayRoute(parsed: ParsedRoute, search: string) {
  const ps = useProjectStore.getState();
  // Composed views (`/threads`, `/kanban`, `/factory`, `/inbox`) accept `?panel=<tool>`.
  if (parsed.liveColumns || parsed.kanban || parsed.factory || parsed.inbox) {
    syncPanelParam(search, useUIStore.getState());
  }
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
      applyProjectOverlayRoute(parsed, location.search);
      return;
    }
    if (parsed.projectId) {
      applyProjectRoute(parsed, location.search);
      return;
    }
    applyRootRoute();
  }, [initialized, route, location.search]);
}
