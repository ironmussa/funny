import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ComponentProps,
  type CSSProperties,
  type ComponentType,
  type ReactNode,
} from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { BrowserPanelSlot } from '@/components/browser-panel/BrowserPanelSlot';
import {
  STORAGE_KEY_FACTORY_LEFT_WIDTH,
  STORAGE_KEY_INBOX_LEFT_WIDTH,
  STORAGE_KEY_KANBAN_LEFT_WIDTH,
  STORAGE_KEY_LEFT_WIDTH,
} from '@/components/dockview/layout-ids';
import type { RightTabSpec } from '@/components/dockview/types';
import { DockviewLayout } from '@/components/DockviewLayout';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { OverlayDialogs } from '@/components/OverlayDialogs';
import { ReviewPaneStateProvider } from '@/components/review-pane/ReviewPaneStateContext';
import { RunnerOnboardingBanner } from '@/components/RunnerOnboardingBanner';
import { useTerminalDockview } from '@/components/terminal/TerminalDockview';
import { ProjectHeader } from '@/components/thread/ProjectHeader';
import { ToolRail } from '@/components/tool-rail/ToolRail';
import { LoadingState } from '@/components/ui/loading-state';
import { SidebarProvider, SidebarInset, useSidebar } from '@/components/ui/sidebar';
import { loadTemplates } from '@/data/templates/loaders';
import { parseRoute } from '@/hooks/route-parser';
import { useActiveThreadId } from '@/hooks/use-active-thread-id';
import { useAppScrollLock } from '@/hooks/use-app-scroll-lock';
import { useAutomationInboxPolling } from '@/hooks/use-automation-inbox-polling';
import { CENTER_PANEL_ATTR, useCenterPanelInset } from '@/hooks/use-center-panel-inset';
import { useDisplayThreadId } from '@/hooks/use-display-thread-id';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { useGlobalShortcuts } from '@/hooks/use-global-shortcuts';
import { LeftViewScope, useLeftView } from '@/hooks/use-left-view';
import { useRouteSync } from '@/hooks/use-route-sync';
import { useSidebarProjectUrlSync } from '@/hooks/use-sidebar-project-url';
import { useTauriAnnotatorEvents } from '@/hooks/use-tauri-annotator-events';
import { useThreadHistoryTracker } from '@/hooks/use-thread-history-tracker';
import { useWS } from '@/hooks/use-ws';
import { resolveLeftPaneOpen } from '@/lib/app-layout';
import { effectiveThreadId, isRightPaneVisible } from '@/lib/grid-right-pane';
import type { LeftView } from '@/lib/left-view';
import { canDoGitOps } from '@/lib/thread-variant';
import { cn } from '@/lib/utils';
import { loadInstalledVisualizers } from '@/lib/visualizer-loader';
import { preloadAllThreadsView } from '@/platform/shortcut-target-preloads';
import { preloadThreadView } from '@/platform/thread-view-loader';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';
import { useProjectStore } from '@/stores/project-store';
import {
  ThreadProvider,
  useActiveThreadSelect,
  useThreadViewSelect,
} from '@/stores/thread-context';
import { setAppNavigate, useThreadStore } from '@/stores/thread-store';
import { selectRightPaneOpen, selectRightPanel, useUIStore } from '@/stores/ui-store';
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
  import('@/components/Sidebar').then((m) => ({ default: m.AppSidebar })),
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
const CommentsPane = lazy(() =>
  import('@/components/CommentsPane').then((m) => ({ default: m.CommentsPane })),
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
const REVIEW_TABS: Array<{ id: string; title: string; Panel: ComponentType }> = [
  { id: 'changes', title: 'Changes', Panel: ChangesPanel },
  { id: 'graph', title: 'History', Panel: GraphPanel },
  { id: 'stash', title: 'Stash', Panel: StashPanel },
  { id: 'worktrees', title: 'Worktrees', Panel: WorktreesPanel },
  { id: 'prs', title: 'PRs', Panel: PRsPanel },
  { id: 'ci', title: 'Actions', Panel: ActionsPanel },
  { id: 'issues', title: 'Issues', Panel: IssuesPanel },
];

/** A review tab's lazy panel, held back until the primary view is ready. */
function ReviewTabPanel({ ready, Panel }: { ready: boolean; Panel: ComponentType }) {
  if (!ready) return RIGHT_PANE_LOADING_FALLBACK;
  return (
    <Suspense fallback={RIGHT_PANE_LOADING_FALLBACK}>
      <Panel />
    </Suspense>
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
 * The browser panel is open or closed per thread: follow the active thread,
 * restoring its state and detaching — never closing — the previous one's session.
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
  const { view, fillsWindow } = useLeftView();
  // A view that fills the window is drawn over everything (FullWindowLeftView,
  // FullWindowInbox): mounting it here as well would load it twice.
  if (fillsWindow) return <div className="bg-sidebar h-full w-full" />;
  if (view === 'threads') {
    return (
      <ErrorBoundary area="sidebar">
        <Suspense fallback={<SidebarPlaceholder />}>
          <AppSidebar />
        </Suspense>
      </ErrorBoundary>
    );
  }
  const View = LEFT_SIDEBAR_VIEWS[view];
  return (
    <ErrorBoundary area={`${view}-sidebar`}>
      <Suspense fallback={<SidebarPlaceholder />}>
        <div className="bg-sidebar flex h-full w-full" data-testid={`${view}-sidebar`}>
          <LeftViewScope value={view}>
            <View />
          </LeftViewScope>
        </div>
      </Suspense>
    </ErrorBoundary>
  );
}

/** What takes the thread list's place in the left sidebar, by view. */
const LEFT_SIDEBAR_VIEWS = {
  kanban: KanbanSidebarView,
  factory: FactoryQueueView,
  inbox: AutomationInboxView,
};

/** The tool rail, able to expand the left sidebar (it opens the sidebar's views there). */
function AppToolRail({ viewsOnly }: { viewsOnly: boolean }) {
  const { setOpen } = useSidebar();
  return <ToolRail viewsOnly={viewsOnly} onShowSidebar={() => setOpen(true)} />;
}

/**
 * The inbox over the whole window (`/inbox`). A thread opened from it carries
 * `?left=inbox`, which shows the inbox as a column beside the thread.
 */
function FullWindowInbox() {
  return (
    <div className="bg-background absolute inset-0 z-30 flex">
      <ErrorBoundary area="automation-inbox">
        <Suspense>
          <LeftViewScope value="inbox">
            <AutomationInboxView />
          </LeftViewScope>
        </Suspense>
      </ErrorBoundary>
    </div>
  );
}

/** Marks the center panel for FullWindowLeftView, which stops at its edges. */
const centerPanelAttr = { [CENTER_PANEL_ATTR]: '' };

/**
 * The kanban board or the factory queue over the whole window (`/kanban`,
 * `/factory`), with no thread column beside it. A thread opened from it
 * carries `?left=<view>`, which shows the view beside the thread.
 */
function FullWindowLeftView({ mode }: { mode: 'kanban' | 'factory' }) {
  const [overlayRef, inset] = useCenterPanelInset();
  // SAFETY: only CSS custom properties, which CSSProperties does not list.
  const insetVars = {
    '--fw-right': `${inset.right}px`,
    '--fw-bottom': `${inset.bottom}px`,
  } as CSSProperties;
  return (
    // It covers the sidebar and the center only: the tool panels (review,
    // files, activity), the browser and the terminal around the center stay
    // visible and usable beside it.
    <div
      ref={overlayRef}
      className="bg-background absolute top-0 right-[var(--fw-right)] bottom-[var(--fw-bottom)] left-0 z-30 flex"
      style={insetVars}
    >
      <ErrorBoundary area={`${mode}-full-window`}>
        <Suspense fallback={<SidebarPlaceholder />}>
          <div className="flex h-full w-full" data-testid={`${mode}-full-window`}>
            <LeftViewScope value={mode}>
              {mode === 'kanban' ? <KanbanSidebarView /> : <FactoryQueueView />}
            </LeftViewScope>
          </div>
        </Suspense>
      </ErrorBoundary>
    </div>
  );
}

/** Whether a view that takes the window's center (or all of it) is open over the left view. */
function anotherViewOpen(s: ReturnType<typeof useUIStore.getState>): boolean {
  return [
    s.generalSettingsOpen,
    s.settingsOpen,
    s.analyticsOpen,
    s.testRunnerOpen,
    s.automationInboxOpen,
    s.addProjectOpen,
    s.liveColumnsOpen,
    s.allThreadsProjectId != null,
  ].some(Boolean);
}

/** The view when it is the board or the queue (the inbox has its own full-window overlay). */
function boardOrQueue(view: LeftView): 'kanban' | 'factory' | null {
  return view === 'kanban' || view === 'factory' ? view : null;
}

/** Which of the board or the queue fills the window, if one does (see FullWindowLeftView). */
function useLeftViewFillingWindow(
  workflowsProjectId: string | null,
  externalClaudeSessionId: string | null,
): 'kanban' | 'factory' | null {
  const { view, fillsWindow } = useLeftView();
  const otherViewOpen = useUIStore(anotherViewOpen);
  const hidden = [!fillsWindow, otherViewOpen, workflowsProjectId, externalClaudeSessionId].some(
    Boolean,
  );
  return hidden ? null : boardOrQueue(view);
}

/**
 * Whether the inbox fills the window, sidebar included (it keeps the rail, so
 * the other views stay one click away). It is drawn over the whole dockview:
 * collapsing the sidebar's edge group would still leave its 40px strip. A
 * full-screen view earlier in the overlay cascade wins over it.
 */
function useInboxFillsWindow(
  workflowsProjectId: string | null,
  externalClaudeSessionId: string | null,
): boolean {
  const otherViewOpen = useUIStore(
    (s) => s.generalSettingsOpen || s.settingsOpen || s.analyticsOpen || s.testRunnerOpen,
  );
  const inboxOpen = useUIStore((s) => s.automationInboxOpen);
  return inboxOpen && !otherViewOpen && !workflowsProjectId && !externalClaudeSessionId;
}

/** The thread panel: its own header (hidden under full-screen views) above the thread. */
function ThreadPanel({ showHeader, children }: { showHeader: boolean; children: ReactNode }) {
  return (
    <div className="flex h-full w-full flex-col">
      {showHeader && (
        <ErrorBoundary area="project-header">
          <ProjectHeader />
        </ErrorBoundary>
      )}
      <div className="min-h-0 flex-1">{children}</div>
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
  const liveColumnsOpen = useUIStore((s) => s.liveColumnsOpen);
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
  const isFullScreenView =
    settingsOpen ||
    generalSettingsOpen ||
    analyticsOpen ||
    !!workflowsProjectId ||
    !!externalClaudeSessionId ||
    testRunnerOpen ||
    automationInboxOpen ||
    addProjectOpen ||
    !!allThreadsProjectId;
  // Note: right-pane resize is now handled by dockview's panel splitters.

  // Browser annotator panel — now lives as a native dockview panel; resize
  // and persistence are handled by dockview's splitter + storage.
  const browserPanelOpen = useBrowserPanelStore((s) => s.open);
  const browserPanelWidth = useBrowserPanelStore((s) => s.browserPanelWidth);
  const togglebrowserPanel = useBrowserPanelStore((s) => s.togglePanel);
  useBrowserPanelThreadSync(activeThreadId);

  // Register navigate so the store can trigger navigation (e.g. from toasts)
  useEffect(() => {
    setAppNavigate(navigate);
  }, [navigate]);

  // Connect WebSocket on mount
  useWS();

  // Sync URL ↔ store
  useRouteSync();
  // The sidebar's picked project lives in the URL (`?project=<id>`).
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

  // The thread grid is not a full-screen view: it is a center view like the
  // thread view, with the sidebar, the tools, the terminal and the browser
  // around it. Analytics and the test runner host the tools too (openspec
  // `tool-panels`). Other full-screen views (settings, workflows, the inbox…)
  // take the whole window.
  const hostsTools = analyticsOpen || testRunnerOpen;
  const hidesTools = isFullScreenView && !hostsTools;
  const inboxFillsWindow = useInboxFillsWindow(workflowsProjectId, externalClaudeSessionId);
  const leftViewFillingWindow = useLeftViewFillingWindow(
    workflowsProjectId,
    externalClaudeSessionId,
  );
  const showsToolRail = !hidesTools || inboxFillsWindow;
  const toolRailVisible = isRightPaneVisible(true, hidesTools, !!effectiveId || hasSelectedProject);
  const rightPaneVisible = reviewPaneOpen && toolRailVisible;
  const reviewSubTab = useUIStore((s) => s.reviewSubTab);
  const setReviewSubTabStore = useUIStore((s) => s.setReviewSubTab);

  // When the user is on the review tab and has git context, the right pane
  // is split into native dockview tabs (Changes/History/Stash/PRs/Actions/Issues). For the
  // other top-level tabs (files / activity / project-mode), we fall back to a
  // single header-less panel.
  const useReviewTabs =
    rightPaneVisible && rightPaneTab === 'review' && (activeThreadCanShowGit || hasSelectedProject);

  const rightTabs: RightTabSpec[] | undefined = useReviewTabs
    ? REVIEW_TABS.map(({ id, title, Panel }) => ({
        id,
        title,
        content: (
          <ErrorBoundary area={`review-${id}`}>
            <ReviewTabPanel ready={primaryViewReady} Panel={Panel} />
          </ErrorBoundary>
        ),
      }))
    : undefined;

  const singleRightPanel =
    rightPaneVisible && !useReviewTabs ? (
      <div className="bg-sidebar h-full w-full overflow-hidden">
        <ErrorBoundary area="right-pane">
          {primaryViewReady ? (
            <Suspense fallback={<LoadingState testId="right-pane-loading" label="Loading…" />}>
              {rightPaneTab === 'comments' ? (
                // Comments work for any viewable thread (owner or sharee), with or
                // without git — unlike files, they are not gated on git context.
                <CommentsPane />
              ) : rightPaneTab === 'files' && (activeThreadCanShowGit || hasSelectedProject) ? (
                <ProjectFilesPane />
              ) : rightPaneTab === 'activity' && !activeThreadCanShowGit && hasSelectedProject ? (
                // Compose mode (no thread) — activity has nothing to render, so
                // show the branch-level review instead via tabs at next render.
                <ReviewPane />
              ) : (
                <ActivityPane />
              )}
            </Suspense>
          ) : (
            <LoadingState testId="right-pane-loading" label="Loading…" />
          )}
        </ErrorBoundary>
      </div>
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
                <ThreadView onReady={markPrimaryViewReady} />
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
                hidesTools={hidesTools}
                hideLeftPane={!!workflowsProjectId}
                browserPanelOpen={browserPanelOpen}
                togglebrowserPanel={togglebrowserPanel}
                browserPanelWidth={browserPanelWidth}
              />
            </ReviewPaneStateProvider>
            {inboxFillsWindow && <FullWindowInbox />}
            {leftViewFillingWindow && <FullWindowLeftView mode={leftViewFillingWindow} />}
          </div>
          {/* The rail holds the view switches (threads, kanban, factory, grid),
            so it stays whenever the tools are not hidden: with nothing to act
            on (no thread, no project) its tools are disabled, not gone. */}
          {showsToolRail && (
            <ErrorBoundary area="tool-rail">
              <AppToolRail viewsOnly={!toolRailVisible} />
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

type RightPaneProps = Pick<
  ComponentProps<typeof DockviewLayout>,
  | 'right'
  | 'rightTabs'
  | 'activeRightTab'
  | 'onActiveRightTabChange'
  | 'rightPaneOpen'
  | 'initialRightWidth'
>;

/** Reads the sidebar context (cookie-backed `open`) and feeds it into
 *  DockviewLayout as `leftPaneOpen` so the SidebarTopBar collapse button
 *  actually collapses the left edge group. Lives inside <SidebarProvider>. */
function SidebarAwareDockview({
  leftPanel,
  centerPanel,
  rightPane,
  terminalDockview,
  hidesTools,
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
  /** A full-screen view that takes the whole window: no terminal or browser beside it. */
  hidesTools: boolean;
  hideLeftPane: boolean;
  browserPanelOpen: boolean;
  togglebrowserPanel: () => void;
  browserPanelWidth: number;
}) {
  const { open: sidebarOpen, setOpen: setSidebarOpen } = useSidebar();
  // The board and the factory queue need more room than the thread list: each keeps its width.
  const leftView = useLeftView();
  const leftWidthMode = LEFT_WIDTH_BY_MODE[leftView.view];
  // A view beside a thread needs the sidebar expanded to be seen.
  const viewBesideThread = leftView.view !== 'threads' && !leftView.fillsWindow;
  useEffect(() => {
    if (viewBesideThread) setSidebarOpen(true);
  }, [viewBesideThread, leftView.view, setSidebarOpen]);
  const browserPanel = useMemo(
    () => (
      <BrowserPanelSlot>
        <BrowserPanel />
      </BrowserPanelSlot>
    ),
    [],
  );

  return (
    <DockviewLayout
      left={leftPanel}
      center={centerPanel}
      {...rightPane}
      leftPaneOpen={resolveLeftPaneOpen(sidebarOpen, hideLeftPane)}
      bottomTabs={terminalDockview.bottomTabs}
      activeBottomTab={terminalDockview.activeBottomTab}
      onActiveBottomTabChange={terminalDockview.onActiveBottomTabChange}
      onBottomTabClose={terminalDockview.onBottomTabClose}
      onBottomTabsReorder={terminalDockview.onBottomTabsReorder}
      bottomPaneOpen={terminalDockview.bottomPaneOpen && !hidesTools}
      bottomPrefixActions={terminalDockview.bottomPrefixActions}
      bottomLeftActions={terminalDockview.bottomLeftActions}
      bottomRightActions={terminalDockview.bottomRightActions}
      browser={browserPanel}
      browserOpen={browserPanelOpen && !hidesTools}
      onBrowserClose={togglebrowserPanel}
      initialLeftWidth={DEFAULT_SIDEBAR_WIDTH}
      leftWidthMode={leftWidthMode}
      initialBrowserWidth={browserPanelWidth}
    />
  );
}
