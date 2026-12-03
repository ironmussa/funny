import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ComponentProps,
  type ComponentType,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';

import { AppSidebar as GlobalSidebar } from '@/components/app-sidebar/AppSidebar';
import { BoardOverlay, LEFT_PANEL_PROPS } from '@/components/BoardOverlay';
import { BrowserPanelSlot } from '@/components/browser-panel/BrowserPanelSlot';
import {
  STORAGE_KEY_FACTORY_LEFT_WIDTH,
  STORAGE_KEY_INBOX_LEFT_WIDTH,
  STORAGE_KEY_KANBAN_LEFT_WIDTH,
  STORAGE_KEY_LEFT_WIDTH,
} from '@/components/dockview/layout-ids';
import type { RightTabSpec, SideDockSpec } from '@/components/dockview/types';
import { DockviewLayout } from '@/components/DockviewLayout';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { OverlayDialogs } from '@/components/OverlayDialogs';
import { ReviewPaneStateProvider } from '@/components/review-pane/ReviewPaneStateContext';
import { RunnerOnboardingBanner } from '@/components/RunnerOnboardingBanner';
import { useTerminalDockview } from '@/components/terminal/TerminalDockview';
import { CloseBesideBoardButton } from '@/components/thread/header/CloseBesideBoardButton';
import { ProjectHeader } from '@/components/thread/ProjectHeader';
import { ToolRail } from '@/components/tool-rail/ToolRail';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/loading-state';
import { SidebarProvider, SidebarInset } from '@/components/ui/sidebar';
import { loadTemplates } from '@/data/templates/loaders';
import { parseRoute } from '@/hooks/route-parser';
import { useActiveThreadId } from '@/hooks/use-active-thread-id';
import { useActiveView } from '@/hooks/use-active-view';
import { useAppScrollLock } from '@/hooks/use-app-scroll-lock';
import { useAutomationInboxPolling } from '@/hooks/use-automation-inbox-polling';
import { CENTER_PANEL_ATTR } from '@/hooks/use-center-panel-inset';
import { useDisplayThreadId } from '@/hooks/use-display-thread-id';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { useGlobalShortcuts } from '@/hooks/use-global-shortcuts';
import { useGridOpen } from '@/hooks/use-grid-open';
import { useLeftView } from '@/hooks/use-left-view';
import { useRouteSync } from '@/hooks/use-route-sync';
import { useSidebarProjectUrlSync } from '@/hooks/use-sidebar-project-url';
import { useTauriAnnotatorEvents } from '@/hooks/use-tauri-annotator-events';
import { useThreadHistoryTracker } from '@/hooks/use-thread-history-tracker';
import { useViewWorkspaces } from '@/hooks/use-view-workspaces';
import { useWS } from '@/hooks/use-ws';
import { effectiveThreadId, isRightPaneVisible } from '@/lib/grid-right-pane';
import { canDoGitOps } from '@/lib/thread-variant';
import {
  REVIEW_TAB_GROUPS,
  type RightPanelId,
  isReviewGroupPanel,
} from '@/lib/tool-panels/registry';
import { cn } from '@/lib/utils';
import {
  type ViewDef,
  boardViewOf,
  reviewTabFor,
  reviewTabNeedsThread,
  viewAcceptsDock,
  showsNavigator,
} from '@/lib/views/registry';
import { loadInstalledVisualizers } from '@/lib/visualizer-loader';
import { preloadAllThreadsView } from '@/platform/shortcut-target-preloads';
import { preloadThreadView } from '@/platform/thread-view-loader';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';
import { useDesktopPanelStore } from '@/stores/desktop-panel-store';
import { useFilesPanelStore } from '@/stores/files-panel-store';
import { useLanesPanelStore } from '@/stores/lanes-panel-store';
import { useProjectStore } from '@/stores/project-store';
import {
  ThreadProvider,
  useActiveThreadSelect,
  useThreadViewSelect,
} from '@/stores/thread-context';
import { setAppNavigate, useThreadStore } from '@/stores/thread-store';
import {
  type ReviewSubTab,
  selectRightPaneOpen,
  selectRightPanel,
  useUIStore,
} from '@/stores/ui-store';
import { registerBuiltinVisualizers } from '@/visualizers/builtin';
import { installVisualizerHostGlobals } from '@/visualizers/host-runtime';

// Visualizer plugin system, before any render:
//  1. Expose the host's React + SDK on globalThis so dynamically-imported
//     plugins resolve `react` / `@funny/plugin-sdk` via the import map to the host's
//     own instances (shared React, no "Invalid hook call").
//  2. Register the built-in visualizers (Mermaid).
installVisualizerHostGlobals();
registerBuiltinVisualizers();

const AppSidebar = lazy(() =>
  import('@/components/Sidebar').then((m) => ({ default: m.ThreadSidebar })),
);
// Direct thread routes start this import in main.tsx, before App's larger
// module graph evaluates. React.lazy reuses that same in-flight request.
const ThreadView = lazy(preloadThreadView);

const SIDEBAR_WIDTH_STORAGE_KEY = 'sidebar_width';
const DEFAULT_SIDEBAR_WIDTH = 240;
const THREADS_LEFT_WIDTH = {
  storageKey: STORAGE_KEY_LEFT_WIDTH,
  defaultWidth: DEFAULT_SIDEBAR_WIDTH,
};
const FACTORY_LEFT_WIDTH = { storageKey: STORAGE_KEY_FACTORY_LEFT_WIDTH, defaultWidth: 560 };
const KANBAN_LEFT_WIDTH = { storageKey: STORAGE_KEY_KANBAN_LEFT_WIDTH, defaultWidth: 900 };
const INBOX_LEFT_WIDTH = { storageKey: STORAGE_KEY_INBOX_LEFT_WIDTH, defaultWidth: 560 };
const LEFT_WIDTH_BY_MODE = {
  threads: THREADS_LEFT_WIDTH,
  kanban: KANBAN_LEFT_WIDTH,
  factory: FACTORY_LEFT_WIDTH,
  inbox: INBOX_LEFT_WIDTH,
} as const;
const RIGHT_PANE_LOADING_FALLBACK = <LoadingState testId="right-pane-loading" label="Loading…" />;

/** Placeholder matching the persisted sidebar width to avoid CLS during lazy load */
function SidebarPlaceholder() {
  let w = DEFAULT_SIDEBAR_WIDTH;
  try {
    const s = localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
    if (s) w = Number(s);
  } catch {}
  return (
    <div
      style={{ '--sidebar-placeholder-width': `${w}px` }}
      className="border-sidebar-border bg-sidebar w-[var(--sidebar-placeholder-width)] shrink-0 border-r"
    />
  );
}

// Lazy-load conditional views (bundle-conditional / bundle-dynamic-imports)
const AllThreadsView = lazy(preloadAllThreadsView);
const reviewPaneImport = () =>
  import('@/components/ReviewPane').then((m) => ({ default: m.ReviewPane }));
const ReviewPane = lazy(reviewPaneImport);
const ChangesPanel = lazy(() =>
  import('@/components/review-pane/panels/ChangesPanel').then((m) => ({
    default: m.ChangesPanel,
  })),
);
const GraphPanel = lazy(() =>
  import('@/components/review-pane/panels/ChangesPanel').then((m) => ({ default: m.GraphPanel })),
);
const WorktreesPanel = lazy(() =>
  import('@/components/review-pane/panels/WorktreesPanel').then((m) => ({
    default: m.WorktreesPanel,
  })),
);
const StashPanel = lazy(() =>
  import('@/components/review-pane/panels/ChangesPanel').then((m) => ({ default: m.StashPanel })),
);
const PRsPanel = lazy(() =>
  import('@/components/review-pane/panels/ChangesPanel').then((m) => ({ default: m.PRsPanel })),
);
const ActionsPanel = lazy(() =>
  import('@/components/review-pane/panels/ChangesPanel').then((m) => ({ default: m.ActionsPanel })),
);
const IssuesPanel = lazy(() =>
  import('@/components/review-pane/panels/ChangesPanel').then((m) => ({ default: m.IssuesPanel })),
);
const TestRunnerPane = lazy(() =>
  import('@/components/TestRunnerPane').then((m) => ({ default: m.TestRunnerPane })),
);
const ActivityPane = lazy(() =>
  import('@/components/ActivityPane').then((m) => ({ default: m.ActivityPane })),
);
const ProjectFilesPane = lazy(() =>
  import('@/components/ProjectFilesPane').then((m) => ({ default: m.ProjectFilesPane })),
);
const DesktopPane = lazy(() =>
  import('@/components/DesktopPane').then((m) => ({ default: m.DesktopPane })),
);
const CommentsPane = lazy(() =>
  import('@/components/CommentsPane').then((m) => ({ default: m.CommentsPane })),
);
const FactoryLanesPane = lazy(() =>
  import('@/components/factory-board/FactoryLanesPane').then((m) => ({
    default: m.FactoryLanesPane,
  })),
);
const SettingsDetailView = lazy(() =>
  import('@/components/SettingsDetailView').then((m) => ({ default: m.SettingsDetailView })),
);
const GeneralSettingsView = lazy(() =>
  import('@/components/GeneralSettingsView').then((m) => ({ default: m.GeneralSettingsView })),
);
const AutomationInboxView = lazy(() =>
  import('@/components/AutomationInboxView').then((m) => ({ default: m.AutomationInboxView })),
);
const AddProjectView = lazy(() =>
  import('@/components/AddProjectView').then((m) => ({ default: m.AddProjectView })),
);
const AnalyticsView = lazy(() =>
  import('@/components/AnalyticsView').then((m) => ({ default: m.AnalyticsView })),
);
const KanbanSidebarView = lazy(() =>
  import('@/components/KanbanSidebarView').then((m) => ({ default: m.KanbanSidebarView })),
);
const FactoryQueueView = lazy(() =>
  import('@/components/FactoryQueueView').then((m) => ({ default: m.FactoryQueueView })),
);
const WorkflowsView = lazy(() =>
  import('@/components/WorkflowsSettings').then((m) => ({ default: m.WorkflowsView })),
);
const LiveColumnsView = lazy(() =>
  import('@/components/LiveColumnsView').then((m) => ({ default: m.LiveColumnsView })),
);
const ExternalClaudeSessionView = lazy(() =>
  import('@/components/ExternalClaudeSessionView').then((m) => ({
    default: m.ExternalClaudeSessionView,
  })),
);
const BrowserPanel = lazy(() =>
  import('@/components/browser-panel/BrowserPanel').then((m) => ({ default: m.BrowserPanel })),
);

/** The review pane's dockview tabs, in order. `id` is the `ReviewSubTab`. */
const REVIEW_TABS: Array<{ id: ReviewSubTab; title: string; Panel: ComponentType }> = [
  { id: 'changes', title: 'Changes', Panel: ChangesPanel },
  { id: 'graph', title: 'History', Panel: GraphPanel },
  { id: 'stash', title: 'Stash', Panel: StashPanel },
  { id: 'worktrees', title: 'Worktrees', Panel: WorktreesPanel },
  { id: 'prs', title: 'PRs', Panel: PRsPanel },
  { id: 'ci', title: 'Actions', Panel: ActionsPanel },
  { id: 'issues', title: 'Issues', Panel: IssuesPanel },
];

/** The surface of every right-side panel: the same background as the thread in the center. */
const RIGHT_PANEL_SURFACE = 'bg-background h-full w-full overflow-hidden';

/** A review tab's lazy panel, held back until the primary view is ready. */
function ReviewTabPanel({
  ready,
  hasContext,
  needsThread,
  Panel,
}: {
  ready: boolean;
  /** A thread with git or a project is selected; without one the tab shows an empty state. */
  hasContext: boolean;
  /** The tab shows only an open thread's git here, and none is open: it says so. */
  needsThread: boolean;
  Panel: ComponentType;
}) {
  return (
    <div className={RIGHT_PANEL_SURFACE}>
      {needsThread ? (
        <NoReviewThread />
      ) : !hasContext ? (
        <NoReviewContext />
      ) : ready ? (
        <Suspense fallback={RIGHT_PANE_LOADING_FALLBACK}>
          <Panel />
        </Suspense>
      ) : (
        RIGHT_PANE_LOADING_FALLBACK
      )}
    </div>
  );
}

/** A review tab with no thread with git and no project selected. */
function NoReviewContext() {
  const { t } = useTranslation();
  return (
    <EmptyState
      testId="review-no-context"
      title={t('review.noContext', 'Select a thread or a project to see its changes')}
    />
  );
}

/** A board's Changes and History are the open thread's: with none open, say so. */
function NoReviewThread() {
  const { t } = useTranslation();
  return (
    <EmptyState
      testId="review-no-thread"
      title={t('review.noThread', 'Open a thread to see its changes and history')}
    />
  );
}

/**
 * Project loading normally starts in AuthGate so it overlaps the lazy App
 * chunk. Keep this fallback for callers that mount App directly.
 */
function useProjectsFallbackLoad() {
  const loadProjects = useProjectStore((s) => s.loadProjects);
  const projectsInitialized = useProjectStore((s) => s.initialized);
  useEffect(() => {
    if (!projectsInitialized) loadProjects();
  }, [loadProjects, projectsInitialized]);
}

/**
 * The browser panel follows the active thread's session (the grid selection
 * while the grid is open), detaching — never closing — the previous one's.
 * Whether it is open does not change with the thread.
 */
function useBrowserPanelThreadSync(activeThreadId: string | null) {
  const syncBrowserThread = useBrowserPanelStore((s) => s.syncActiveThread);
  useEffect(() => {
    syncBrowserThread(activeThreadId);
  }, [activeThreadId, syncBrowserThread]);
}

/**
 * Whether the thread the right pane follows supports git: the grid selection
 * while the grid is open, the active thread otherwise.
 */
function useRightPaneCanShowGit(liveColumnsOpen: boolean, gridSelectedThreadId: string | null) {
  // Boolean selections: App must not re-render on every streamed message.
  const gridSelectedCanDoGit = useThreadViewSelect(gridSelectedThreadId, canDoGitOps);
  const activeCanDoGit = useActiveThreadSelect(canDoGitOps);
  if (!liveColumnsOpen) return activeCanDoGit;
  return gridSelectedThreadId ? gridSelectedCanDoGit : false;
}

/**
 * The left sidebar: the thread list, or the kanban board, factory queue or
 * automation inbox in its place. The URL decides which (`lib/left-view.ts`):
 * a thread opened from one of them carries `?left=<view>`, so the view stays
 * here beside the thread, and the back button undoes it. On its own route
 * (`/kanban`, `/factory`, `/inbox`) the view fills the window instead.
 */
function LeftSidebar() {
  const { view } = useLeftView();
  if (view === 'threads') {
    return (
      <ErrorBoundary area="sidebar">
        <Suspense fallback={<SidebarPlaceholder />}>
          <AppSidebar />
        </Suspense>
      </ErrorBoundary>
    );
  }
  // A board view is drawn over this column (BoardOverlay), never in it: one
  // board stays mounted when a thread opens beside it and when it closes, so
  // its cards are not built again each time.
  return <div className="bg-background h-full w-full" {...LEFT_PANEL_PROPS} />;
}

/** What takes the thread list's place in the left sidebar, by view. */
const LEFT_SIDEBAR_VIEWS = {
  kanban: KanbanSidebarView,
  factory: FactoryQueueView,
  inbox: AutomationInboxView,
};

/** Marks the center panel for BoardOverlay, which stops at its edges. */
const centerPanelAttr = { [CENTER_PANEL_ATTR]: '' };

/** The thread panel: its own header (hidden under full-screen views) above the thread. */
function ThreadPanel({ showHeader, children }: { showHeader: boolean; children: ReactNode }) {
  return (
    // `group/thread-panel`: the close button beside a board shows on hover, as in a grid column.
    <div className="group/thread-panel flex h-full w-full flex-col">
      {showHeader && (
        <ErrorBoundary area="project-header">
          <ProjectHeader trailing={<CloseBesideBoardButton />} />
        </ErrorBoundary>
      )}
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}

/**
 * The dockview tabs of the open review panel (review or GitHub): its group's tabs
 * that the active view shows (openspec `composed-views`). None for any other panel.
 */
function reviewTabsFor(
  view: ViewDef,
  panel: RightPanelId | undefined,
  ready: boolean,
  hasContext: boolean,
  hasThreadGit: boolean,
): RightTabSpec[] | undefined {
  if (!isReviewGroupPanel(panel)) return undefined;
  return REVIEW_TABS.flatMap(({ id, title, Panel }) =>
    !REVIEW_TAB_GROUPS[panel].includes(id) ||
    (view.kind === 'composed' && !view.reviewTabs.includes(id))
      ? []
      : [
          {
            id,
            title,
            content: (
              <ErrorBoundary area={`review-${id}`}>
                <ReviewTabPanel
                  ready={ready}
                  hasContext={hasContext}
                  needsThread={!hasThreadGit && reviewTabNeedsThread(view, id)}
                  Panel={Panel}
                />
              </ErrorBoundary>
            ),
          },
        ],
  );
}

/** What the header-less right panel shows for the open tool dock. */
function RightPanelContent({
  tab,
  canShowGit,
  hasSelectedProject,
}: {
  tab: RightPanelId | undefined;
  canShowGit: boolean;
  hasSelectedProject: boolean;
}) {
  // Comments work for any viewable thread (owner or sharee), with or without
  // git — unlike files, they are not gated on git context.
  if (tab === 'comments') return <CommentsPane />;
  // Compose mode (no thread) — activity has nothing to render, so show the
  // branch-level review instead via tabs at next render.
  if (tab === 'activity' && !canShowGit && hasSelectedProject) return <ReviewPane />;
  return <ActivityPane />;
}

/**
 * The right pane when it is not the review tabs: one header-less panel for the
 * open tool dock (comments, activity).
 */
function SingleRightPanel({
  tab,
  ready,
  canShowGit,
  hasSelectedProject,
}: {
  tab: RightPanelId | undefined;
  ready: boolean;
  canShowGit: boolean;
  hasSelectedProject: boolean;
}) {
  return (
    <div className={RIGHT_PANEL_SURFACE}>
      <ErrorBoundary area="right-pane">
        {ready ? (
          <Suspense fallback={<LoadingState testId="right-pane-loading" label="Loading…" />}>
            <RightPanelContent
              tab={tab}
              canShowGit={canShowGit}
              hasSelectedProject={hasSelectedProject}
            />
          </Suspense>
        ) : (
          <LoadingState testId="right-pane-loading" label="Loading…" />
        )}
      </ErrorBoundary>
    </div>
  );
}

export function App() {
  useAppScrollLock();

  const [primaryViewReady, setPrimaryViewReady] = useState(false);
  const markPrimaryViewReady = useCallback(() => setPrimaryViewReady(true), []);

  const loadScratchThreads = useThreadStore((s) => s.loadScratchThreads);
  const loadSharedThreads = useThreadStore((s) => s.loadSharedThreads);
  const reviewPaneOpen = useUIStore(selectRightPaneOpen);
  const reviewPaneWidth = useUIStore((s) => s.reviewPaneWidth);
  const rightPaneTab = useUIStore(selectRightPanel);
  const settingsOpen = useUIStore((s) => s.settingsOpen);
  const generalSettingsOpen = useUIStore((s) => s.generalSettingsOpen);
  const allThreadsProjectId = useUIStore((s) => s.allThreadsProjectId);
  const automationInboxOpen = useUIStore((s) => s.automationInboxOpen);
  const addProjectOpen = useUIStore((s) => s.addProjectOpen);
  const analyticsOpen = useUIStore((s) => s.analyticsOpen);
  const liveColumnsOpen = useGridOpen();
  const testRunnerOpen = useUIStore((s) => s.testRunnerOpen);
  // App-wide thread context is anchored to the URL (route-driven). The chat
  // pane uses the deferred displayThreadId below for INP; everything else
  // (header, review pane) reads this immediate, URL-derived id.
  const activeThreadId = useActiveThreadId();
  const displayThreadId = useDisplayThreadId();
  // While the grid view is open, the app-level thread context + right pane act
  // on the grid-selected thread (which has no URL), not the URL-derived active
  // thread. Outside the grid, nothing changes. See `grid-thread-actions`.
  const gridSelectedThreadId = useUIStore((s) => s.gridSelectedThreadId);
  const effectiveId = effectiveThreadId(liveColumnsOpen, gridSelectedThreadId, activeThreadId);
  const activeThreadCanShowGit = useRightPaneCanShowGit(liveColumnsOpen, gridSelectedThreadId);
  const hasSelectedProject = useProjectStore((s) => s.selectedProjectId != null);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const parsedRoute = useMemo(() => parseRoute(pathname), [pathname]);
  const externalClaudeSessionId = parsedRoute.externalClaudeSessionId;
  const workflowsProjectId = parsedRoute.workflowsProjectId;

  // --- Right panel layout ---
  // The active view (openspec `composed-views`) decides what fills the center
  // and whether the tools stay around it.
  const activeView = useActiveView();
  const activeBoard = boardViewOf(activeView);
  const boardFillingWindow = activeBoard && activeView.boardFillsWindow ? activeBoard : null;
  // The board beside a thread opened from it (`?left=<view>`): drawn by the
  // same BoardOverlay, over the navigator only.
  const leftView = useLeftView();
  const boardBeside =
    activeBoard && !boardFillingWindow && leftView.view === activeBoard ? activeBoard : null;
  const overlayBoard = boardFillingWindow ?? boardBeside;
  const boardCoversCenter = boardFillingWindow !== null;
  // Drawn over the center: a single view or the tests (which also hide the navigator).
  const isFullScreenView = activeView.def.kind === 'single' || activeView.testsInCenter;
  // Note: right-pane resize is now handled by dockview's panel splitters.

  // Browser annotator panel — now lives as a native dockview panel; resize
  // and persistence are handled by dockview's splitter + storage.
  const browserPanelOpen = useBrowserPanelStore((s) => s.open);
  const browserPanelWidth = useBrowserPanelStore((s) => s.browserPanelWidth);
  const togglebrowserPanel = useBrowserPanelStore((s) => s.togglePanel);
  useBrowserPanelThreadSync(effectiveId);

  // Register navigate so the store can trigger navigation (e.g. from toasts)
  useEffect(() => {
    setAppNavigate(navigate);
  }, [navigate]);

  // Connect WebSocket on mount
  useWS();

  // Sync URL ↔ store
  useRouteSync();
  // The picked projects live in a scoped view's URL (`?projects=<id>,<id>`).
  useSidebarProjectUrlSync();

  useProjectsFallbackLoad();

  // Load the remaining app data on mount (auth already initialized by AuthGate).
  useEffect(() => {
    void loadTemplates();
    loadScratchThreads();
    loadSharedThreads();
    // Load installed visualizer extensions (best-effort; failures are logged
    // and never block the app). Runs after auth since AuthGate gates App.
    void loadInstalledVisualizers();
  }, [loadScratchThreads, loadSharedThreads]);

  useDocumentTitle();
  useAutomationInboxPolling();

  // Global keyboard shortcuts (extracted to dedicated hook). All three dialog
  // toggles must go through the store so its mutual-exclusion logic fires
  // (opening one closes the others — see ui-store setters).
  const toggleCommandPalette = useUIStore((s) => s.toggleCommandPalette);
  const toggleFileSearch = useUIStore((s) => s.toggleFileSearch);
  const toggleTextSearch = useUIStore((s) => s.toggleTextSearch);
  useGlobalShortcuts(toggleCommandPalette, toggleFileSearch, toggleTextSearch);
  useThreadHistoryTracker();
  useTauriAnnotatorEvents();

  // Terminals live as native dockview tabs below the center pane.
  const terminalDockview = useTerminalDockview();

  // --- Dockview panels ---

  const leftPanel = <LeftSidebar />;

  // A single view takes the whole window, with no tools around it; a composed
  // view shows only the docks it accepts (openspec `composed-views`). Each
  // composed view keeps its own docks across visits.
  useViewWorkspaces();
  const viewDef = activeView.def;
  const hidesTools = viewDef.kind === 'single';
  const hidesTerminal = hidesTools || !viewAcceptsDock(viewDef, 'terminal');
  const hidesBrowser = hidesTools || !viewAcceptsDock(viewDef, 'browser');
  const hidesDesktop = hidesTools || !viewAcceptsDock(viewDef, 'desktop');
  const hidesFiles = hidesTools || !viewAcceptsDock(viewDef, 'files');
  const hidesLanes = hidesTools || !viewAcceptsDock(viewDef, 'lanes');
  // The rail holds only tool docks; a single view has none (the global sidebar holds the views).
  const showsToolRail = !hidesTools;
  // The rail's tool docks stay whatever is selected: what is selected changes
  // what a dock shows, never which docks are there.
  const toolRailVisible = isRightPaneVisible(true, hidesTools);
  const rightPaneVisible =
    isRightPaneVisible(reviewPaneOpen, hidesTools) &&
    (!rightPaneTab || viewAcceptsDock(viewDef, rightPaneTab));
  // Whether the review tabs have a thread with git or a project to show.
  const reviewHasContext = activeThreadCanShowGit || hasSelectedProject;
  // The review tabs this view shows, and the sub-tab to show when the stored one is not among them.
  const reviewSubTab = reviewTabFor(
    viewDef,
    useUIStore((s) => s.reviewSubTab),
  );
  const setReviewSubTabStore = useUIStore((s) => s.setReviewSubTab);

  // The review and GitHub panels are dockview tabs, kept (empty) without a selection so a
  // selection change never rebuilds the pane; every other panel is a single panel.
  const rightTabs = reviewTabsFor(
    viewDef,
    rightPaneVisible ? rightPaneTab : undefined,
    primaryViewReady,
    reviewHasContext,
    activeThreadCanShowGit,
  );

  const singleRightPanel =
    rightPaneVisible && !rightTabs ? (
      <SingleRightPanel
        tab={rightPaneTab}
        ready={primaryViewReady}
        canShowGit={activeThreadCanShowGit}
        hasSelectedProject={hasSelectedProject}
      />
    ) : undefined;

  const threadContent = useMemo(
    () => (
      <div className="relative flex h-full w-full">
        <ErrorBoundary area="main-content">
          {/* Overlay views — same priority cascade as before. Wrapped in its
          own Suspense so a lazy overlay's first-load suspension does not
          unmount the persistent ThreadView below. */}
          {isFullScreenView && (
            <Suspense>
              <div className="absolute inset-0 z-10 flex">
                {workflowsProjectId ? (
                  <WorkflowsView projectId={workflowsProjectId} />
                ) : generalSettingsOpen ? (
                  <GeneralSettingsView />
                ) : settingsOpen ? (
                  <SettingsDetailView />
                ) : analyticsOpen ? (
                  <AnalyticsView />
                ) : externalClaudeSessionId ? (
                  <ExternalClaudeSessionView sessionId={externalClaudeSessionId} />
                ) : testRunnerOpen ? (
                  <TestRunnerPane />
                ) : automationInboxOpen ? null : addProjectOpen ? (
                  <AddProjectView />
                ) : allThreadsProjectId ? (
                  <AllThreadsView />
                ) : null}
              </div>
            </Suspense>
          )}

          {/* ThreadView stays mounted under any overlay so returning from
          Settings/Analytics/etc. is instant (no message refetch / Monaco
          / syntax-highlight re-render). Hidden via display:none when an
          overlay is active. */}
          {liveColumnsOpen && !isFullScreenView && (
            <Suspense>
              <div className="flex min-h-0 min-w-0 flex-1">
                <LiveColumnsView />
              </div>
            </Suspense>
          )}
          <Suspense>
            <div
              className={cn(
                'flex min-h-0 min-w-0 flex-1',
                (isFullScreenView || liveColumnsOpen) && 'hidden',
              )}
            >
              <ThreadProvider threadId={displayThreadId}>
                <ThreadView onReady={markPrimaryViewReady} covered={boardCoversCenter} />
              </ThreadProvider>
            </div>
          </Suspense>
        </ErrorBoundary>
      </div>
    ),
    [
      addProjectOpen,
      allThreadsProjectId,
      analyticsOpen,
      automationInboxOpen,
      boardCoversCenter,
      displayThreadId,
      externalClaudeSessionId,
      generalSettingsOpen,
      isFullScreenView,
      liveColumnsOpen,
      markPrimaryViewReady,
      settingsOpen,
      testRunnerOpen,
      workflowsProjectId,
    ],
  );

  const centerPanel = (
    <SidebarInset {...centerPanelAttr} className="relative flex h-full flex-col overflow-hidden">
      <ErrorBoundary area="runner-onboarding">
        {/* The runner status arrives after the primary layout. Keep its banner
        out of normal flow so it cannot resize the Dockview and cause CLS. */}
        <div
          className={cn(
            'pointer-events-none absolute inset-x-0 z-20',
            isFullScreenView || liveColumnsOpen ? 'top-0' : 'top-12',
          )}
        >
          <div className="pointer-events-auto">
            <RunnerOnboardingBanner />
          </div>
        </div>
      </ErrorBoundary>
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <ThreadPanel showHeader={!isFullScreenView && !liveColumnsOpen}>
          {threadContent}
        </ThreadPanel>
      </div>
    </SidebarInset>
  );

  return (
    <SidebarProvider defaultOpen={true} className="h-dvh min-h-0 overflow-hidden">
      {/* The global sidebar: project, views, preferences and user (openspec `composed-views`). */}
      <ErrorBoundary area="app-sidebar">
        <GlobalSidebar />
      </ErrorBoundary>
      <ThreadProvider threadId={effectiveId}>
        <div className="flex min-h-0 flex-1 overflow-hidden" data-testid="main-panel-group">
          <div className="relative flex min-h-0 min-w-0 flex-1">
            <ReviewPaneStateProvider>
              <SidebarAwareDockview
                leftPanel={leftPanel}
                centerPanel={centerPanel}
                rightPane={{
                  right: singleRightPanel,
                  rightTabs,
                  activeRightTab: reviewSubTab,
                  onActiveRightTabChange: (id) =>
                    // SAFETY: the ids come from rightTabs, built from REVIEW_TABS, whose ids are all ReviewSubTab names.
                    setReviewSubTabStore(id as typeof reviewSubTab),
                  rightPaneOpen: rightPaneVisible,
                  initialRightWidth: Math.round(window.innerWidth * (reviewPaneWidth / 100)),
                }}
                terminalDockview={terminalDockview}
                hidesTerminal={hidesTerminal}
                hidesBrowser={hidesBrowser}
                hidesDesktop={hidesDesktop}
                hidesFiles={hidesFiles}
                hidesLanes={hidesLanes}
                hideLeftPane={!showsNavigator(activeView)}
                browserPanelOpen={browserPanelOpen}
                togglebrowserPanel={togglebrowserPanel}
                browserPanelWidth={browserPanelWidth}
              />
            </ReviewPaneStateProvider>
            {overlayBoard && (
              <BoardOverlay
                mode={overlayBoard}
                view={LEFT_SIDEBAR_VIEWS[overlayBoard]}
                fillsWindow={boardFillingWindow !== null}
                fallback={<SidebarPlaceholder />}
              />
            )}
          </div>
          {/* The rail holds the view switches (threads, kanban, factory, grid),
            so it stays whenever the tools are not hidden: with nothing to act
            on (no thread, no project) its tools are disabled, not gone. */}
          {showsToolRail && (
            <ErrorBoundary area="tool-rail">
              <ToolRail viewsOnly={!toolRailVisible} />
            </ErrorBoundary>
          )}
        </div>

        {/* Global overlays — kept inside ThreadProvider so dialogs that read
          thread context (e.g. FileSearchDialog → useThreadWorktreePath) work. */}
        <OverlayDialogs />
      </ThreadProvider>
    </SidebarProvider>
  );
}

/** The Desktop dock's content: the same element on every render, so its panel is not re-created. */
const DESKTOP_DOCK_PANEL = (
  <div className={RIGHT_PANEL_SURFACE}>
    <ErrorBoundary area="desktop-panel">
      <Suspense fallback={<LoadingState testId="desktop-panel-loading" label="Loading…" />}>
        <DesktopPane />
      </Suspense>
    </ErrorBoundary>
  </div>
);

/** The Files dock's content: the project's file tree, the same element on every render. */
const FILES_DOCK_PANEL = (
  <div className={RIGHT_PANEL_SURFACE}>
    <ErrorBoundary area="files-panel">
      <Suspense fallback={<LoadingState testId="files-panel-loading" label="Loading…" />}>
        <ProjectFilesPane />
      </Suspense>
    </ErrorBoundary>
  </div>
);

/** The Factory lanes dock's content: the factory's lanes, the same element on every render. */
const LANES_DOCK_PANEL = (
  <div className={RIGHT_PANEL_SURFACE}>
    <ErrorBoundary area="lanes-panel">
      <Suspense fallback={<LoadingState testId="lanes-panel-loading" label="Loading…" />}>
        <FactoryLanesPane />
      </Suspense>
    </ErrorBoundary>
  </div>
);

/**
 * The side docks for the layout (Desktop, Files, Factory lanes): each its own panel with a
 * tab, like the browser's, shown while it is open and the active view accepts it.
 */
function useSideDocks({
  hidesDesktop,
  hidesFiles,
  hidesLanes,
}: {
  hidesDesktop: boolean;
  hidesFiles: boolean;
  hidesLanes: boolean;
}): readonly SideDockSpec[] {
  const { t } = useTranslation();
  const desktopOpen = useDesktopPanelStore((s) => s.open);
  const setDesktopOpen = useDesktopPanelStore((s) => s.setOpen);
  const filesOpen = useFilesPanelStore((s) => s.open);
  const setFilesOpen = useFilesPanelStore((s) => s.setOpen);
  const lanesOpen = useLanesPanelStore((s) => s.open);
  const setLanesOpen = useLanesPanelStore((s) => s.setOpen);
  const lanesTitle = t('factoryView.factoryLanes', 'Factory lanes');
  const desktopTitle = t('desktopPanel.title', 'Desktop');
  const filesTitle = t('projectFiles.title', 'Project Files');
  return useMemo(
    () => [
      {
        id: 'desktop',
        title: desktopTitle,
        content: DESKTOP_DOCK_PANEL,
        open: desktopOpen && !hidesDesktop,
        onClose: () => setDesktopOpen(false),
      },
      {
        id: 'files',
        title: filesTitle,
        content: FILES_DOCK_PANEL,
        open: filesOpen && !hidesFiles,
        onClose: () => setFilesOpen(false),
      },
      {
        id: 'lanes',
        title: lanesTitle,
        content: LANES_DOCK_PANEL,
        open: lanesOpen && !hidesLanes,
        onClose: () => setLanesOpen(false),
      },
    ],
    [
      desktopOpen,
      desktopTitle,
      filesOpen,
      filesTitle,
      hidesDesktop,
      hidesFiles,
      hidesLanes,
      lanesOpen,
      lanesTitle,
      setDesktopOpen,
      setFilesOpen,
      setLanesOpen,
    ],
  );
}

type RightPaneProps = Pick<
  ComponentProps<typeof DockviewLayout>,
  | 'right'
  | 'rightTabs'
  | 'activeRightTab'
  | 'onActiveRightTabChange'
  | 'rightPaneOpen'
  | 'initialRightWidth'
>;

/** The dockview of the window, with the active view's navigator on the left
 *  (shown only for views that have one; nothing else opens or closes it). */
function SidebarAwareDockview({
  leftPanel,
  centerPanel,
  rightPane,
  terminalDockview,
  hidesTerminal,
  hidesBrowser,
  hidesDesktop,
  hidesFiles,
  hidesLanes,
  hideLeftPane,
  browserPanelOpen,
  togglebrowserPanel,
  browserPanelWidth,
}: {
  leftPanel: ReactNode;
  centerPanel: ReactNode;
  /** The right tool panel (openspec `tool-panels`): one group of the same dockview. */
  rightPane: RightPaneProps;
  terminalDockview: ReturnType<typeof useTerminalDockview>;
  /** The active view shows no terminal (a single view, or one that does not accept it). */
  hidesTerminal: boolean;
  /** The active view shows no browser. */
  hidesBrowser: boolean;
  /** The active view shows no Desktop dock. */
  hidesDesktop: boolean;
  /** The active view shows no Files dock. */
  hidesFiles: boolean;
  /** The active view shows no Factory lanes dock. */
  hidesLanes: boolean;
  hideLeftPane: boolean;
  browserPanelOpen: boolean;
  togglebrowserPanel: () => void;
  browserPanelWidth: number;
}) {
  // The board and the factory queue need more room than the thread list: each keeps its width.
  const leftView = useLeftView();
  const leftWidthMode = LEFT_WIDTH_BY_MODE[leftView.view];
  const browserPanel = useMemo(
    () => (
      <BrowserPanelSlot>
        <div className={RIGHT_PANEL_SURFACE}>
          <BrowserPanel />
        </div>
      </BrowserPanelSlot>
    ),
    [],
  );
  const sideDocks = useSideDocks({ hidesDesktop, hidesFiles, hidesLanes });

  return (
    <DockviewLayout
      left={leftPanel}
      center={centerPanel}
      {...rightPane}
      leftPaneOpen={!hideLeftPane}
      bottomTabs={terminalDockview.bottomTabs}
      activeBottomTab={terminalDockview.activeBottomTab}
      onActiveBottomTabChange={terminalDockview.onActiveBottomTabChange}
      onBottomTabClose={terminalDockview.onBottomTabClose}
      onBottomTabsReorder={terminalDockview.onBottomTabsReorder}
      bottomPaneOpen={terminalDockview.bottomPaneOpen && !hidesTerminal}
      bottomPrefixActions={terminalDockview.bottomPrefixActions}
      bottomLeftActions={terminalDockview.bottomLeftActions}
      bottomRightActions={terminalDockview.bottomRightActions}
      browser={browserPanel}
      browserOpen={browserPanelOpen && !hidesBrowser}
      onBrowserClose={togglebrowserPanel}
      sideDocks={sideDocks}
      initialLeftWidth={DEFAULT_SIDEBAR_WIDTH}
      leftWidthMode={leftWidthMode}
      initialBrowserWidth={browserPanelWidth}
    />
  );
}
