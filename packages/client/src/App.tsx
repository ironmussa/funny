import {
  Activity,
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { AppSidebar as GlobalSidebar } from '@/components/app-sidebar/AppSidebar';
import { BoardOverlays, LEFT_PANEL_PROPS } from '@/components/BoardOverlay';
import { BoardThreadPopup } from '@/components/BoardThreadPopup';
import {
  STORAGE_KEY_FACTORY_LEFT_WIDTH,
  STORAGE_KEY_INBOX_LEFT_WIDTH,
  STORAGE_KEY_KANBAN_LEFT_WIDTH,
  STORAGE_KEY_LEFT_WIDTH,
} from '@/components/dockview/layout-ids';
import { DockviewLayout, type WorkbenchToolsSpec } from '@/components/DockviewLayout';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { FullScreenViewContent } from '@/components/FullScreenViewContent';
import { OverlayDialogs } from '@/components/OverlayDialogs';
import { RenderProfiler } from '@/components/RenderProfiler';
import { ReviewPaneStateProvider } from '@/components/review-pane/ReviewPaneStateContext';
import { RunnerOnboardingBanner } from '@/components/RunnerOnboardingBanner';
import { useTerminalDockview } from '@/components/terminal/TerminalDockview';
import { CloseBesideBoardButton } from '@/components/thread/header/CloseBesideBoardButton';
import { ProjectHeader } from '@/components/thread/ProjectHeader';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/loading-state';
import { SidebarProvider, SidebarInset } from '@/components/ui/sidebar';
import { renderToolContent } from '@/components/workbench/tool-components';
import { ToolLauncher } from '@/components/workbench/ToolLauncher';
import { useBrowserTabSync } from '@/components/workbench/use-browser-tab-sync';
import { suspendWorkbench } from '@/components/workbench/workbench-controller';
import { loadTemplates } from '@/data/templates/loaders';
import { useActiveThreadId } from '@/hooks/use-active-thread-id';
import { useActiveView } from '@/hooks/use-active-view';
import { useAppScrollLock } from '@/hooks/use-app-scroll-lock';
import { useAutomationInboxPolling } from '@/hooks/use-automation-inbox-polling';
import { CENTER_PANEL_ATTR } from '@/hooks/use-center-panel-inset';
import { useDesktopTitleBar } from '@/hooks/use-desktop-title-bar';
import { useDisplayThreadId } from '@/hooks/use-display-thread-id';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { useGlobalShortcuts } from '@/hooks/use-global-shortcuts';
import { useGridOpen } from '@/hooks/use-grid-open';
import { useHasBeenTrue } from '@/hooks/use-has-been-true';
import { useLeftView } from '@/hooks/use-left-view';
import { useRouteSync } from '@/hooks/use-route-sync';
import { useSidebarProjectUrlSync } from '@/hooks/use-sidebar-project-url';
import { useThreadHistoryTracker } from '@/hooks/use-thread-history-tracker';
import { useViewWorkspaces } from '@/hooks/use-view-workspaces';
import { useWS } from '@/hooks/use-ws';
import { effectiveThreadId } from '@/lib/grid-right-pane';
import { canDoGitOps } from '@/lib/thread-variant';
import { TOOLS, type ToolId, findTool } from '@/lib/tool-panels/registry';
import { cn } from '@/lib/utils';
import { boardOverlayOf, centerContentOf, type CenterContentKind } from '@/lib/views/center-layout';
import {
  type ViewDef,
  toolNeedsThread,
  viewAcceptsTool,
  showsNavigator,
} from '@/lib/views/registry';
import { loadInstalledVisualizers } from '@/lib/visualizer-loader';
import { preloadThreadView } from '@/platform/thread-view-loader';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';
import { useNavigatorStore } from '@/stores/navigator-store';
import { useProjectStore } from '@/stores/project-store';
import {
  ThreadProvider,
  useActiveThreadSelect,
  useThreadViewSelect,
} from '@/stores/thread-context';
import { setAppNavigate, useThreadStore } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';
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
      className="bg-sidebar w-[var(--sidebar-placeholder-width)] shrink-0"
    />
  );
}

// Lazy-load conditional views (bundle-conditional / bundle-dynamic-imports)
const AutomationInboxView = lazy(() =>
  import('@/components/AutomationInboxView').then((m) => ({ default: m.AutomationInboxView })),
);
const KanbanSidebarView = lazy(() =>
  import('@/components/KanbanSidebarView').then((m) => ({ default: m.KanbanSidebarView })),
);
const FactoryQueueView = lazy(() =>
  import('@/components/FactoryQueueView').then((m) => ({ default: m.FactoryQueueView })),
);
const LiveColumnsView = lazy(() =>
  import('@/components/LiveColumnsView').then((m) => ({ default: m.LiveColumnsView })),
);

/** The surface of every right-side panel: the same background as the thread in the center. */
const RIGHT_PANEL_SURFACE = 'bg-background h-full w-full overflow-clip';

/** A review tab's lazy panel, held back until the primary view is ready. */
function ReviewTabPanel({
  ready,
  hasContext,
  needsThread,
  children,
}: {
  ready: boolean;
  /** A thread with git or a project is selected; without one the tab shows an empty state. */
  hasContext: boolean;
  /** The tab shows only an open thread's git here, and none is open: it says so. */
  needsThread: boolean;
  /** The tool's content, shown once the primary view is ready. */
  children: ReactNode;
}) {
  return (
    <div className={RIGHT_PANEL_SURFACE}>
      {needsThread ? (
        <NoReviewThread />
      ) : !hasContext ? (
        <NoReviewContext />
      ) : ready ? (
        <Suspense fallback={RIGHT_PANE_LOADING_FALLBACK}>{children}</Suspense>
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
 * (under the thread's popup, or here beside it for the inbox), and the back
 * button undoes it. On its own route
 * (`/kanban`, `/factory`, `/inbox`) the view fills the window instead.
 */
function LeftSidebar() {
  const { view } = useLeftView();
  const showsList = view === 'threads';
  // The thread list stays mounted (hidden) while a board is shown, so coming
  // back to the threads does not build it again (it took ~260 ms to mount).
  const keepsList = useHasBeenTrue(showsList);
  return (
    <>
      {keepsList && (
        <Activity mode={showsList ? 'visible' : 'hidden'}>
          <ErrorBoundary area="sidebar">
            <Suspense fallback={<SidebarPlaceholder />}>
              <RenderProfiler surface="sidebar">
                <AppSidebar />
              </RenderProfiler>
            </Suspense>
          </ErrorBoundary>
        </Activity>
      )}
      {/* A board view is drawn over this column (BoardOverlays), never in it: one
        board stays mounted when a thread opens beside it and when it closes, so
        its cards are not built again each time. */}
      {!showsList && <div className="bg-background h-full w-full" {...LEFT_PANEL_PROPS} />}
    </>
  );
}

/** What takes the thread list's place in the left sidebar, by view. */
const LEFT_SIDEBAR_VIEWS = {
  kanban: KanbanSidebarView,
  factory: FactoryQueueView,
  inbox: AutomationInboxView,
};

/** What a board shows while its code loads; one element, so the kept boards stay memoized. */
const BOARD_FALLBACK = <SidebarPlaceholder />;

/** Marks the center panel for BoardOverlay, which stops at its edges. */
const centerPanelAttr = { [CENTER_PANEL_ATTR]: '' };

/** The thread panel: its own header (hidden under full-screen views) above the thread. */
function ThreadPanel({ showHeader, children }: { showHeader: boolean; children: ReactNode }) {
  return (
    // `group/thread-panel`: the close button beside a board shows on hover, as in a grid column.
    <div className="group/thread-panel flex h-full w-full flex-col">
      {showHeader && (
        <ErrorBoundary area="project-header">
          <RenderProfiler surface="project-header">
            <ProjectHeader trailing={<CloseBesideBoardButton />} />
          </RenderProfiler>
        </ErrorBoundary>
      )}
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}

/** The tools the workbench owns; the terminal (a `bottom:` panel) and the test runner (a view) open through their stores. */
const WORKBENCH_TOOLS: readonly ToolId[] = TOOLS.filter(
  (tool) => tool.id !== 'terminal' && tool.id !== 'tests',
).map((tool) => tool.id);

/** What a workbench tool tab shows (openspec `unified-tool-workbench`). */
function WorkbenchToolPanel({
  toolId,
  instanceId,
  view,
  ready,
  hasContext,
  hasThreadGit,
}: {
  toolId: ToolId;
  instanceId: string | undefined;
  view: ViewDef;
  ready: boolean;
  /** A thread with git or a project is selected. */
  hasContext: boolean;
  hasThreadGit: boolean;
}) {
  const tool = findTool(toolId);
  if (!tool) return null;
  if (tool.legacyReviewTab) {
    return (
      <RenderProfiler surface={`tool-${toolId}`}>
        <ErrorBoundary area={`review-${tool.legacyReviewTab}`}>
          <ReviewTabPanel
            ready={ready}
            hasContext={hasContext}
            needsThread={!hasThreadGit && toolNeedsThread(view, toolId)}
          >
            {renderToolContent(toolId, instanceId)}
          </ReviewTabPanel>
        </ErrorBoundary>
      </RenderProfiler>
    );
  }
  return (
    <RenderProfiler surface={`tool-${toolId}`}>
      <div className={RIGHT_PANEL_SURFACE}>
        <ErrorBoundary area={`tool-${toolId}`}>
          {ready ? (
            <Suspense fallback={RIGHT_PANE_LOADING_FALLBACK}>
              {renderToolContent(toolId, instanceId)}
            </Suspense>
          ) : (
            RIGHT_PANE_LOADING_FALLBACK
          )}
        </ErrorBoundary>
      </div>
    </RenderProfiler>
  );
}

/**
 * A single view (settings, analytics…) hides the workbench and leaving it
 * brings the tabs back. The tools a composed view does not accept are closed
 * by the view workspaces (`useViewWorkspaces`).
 */
function useSuspendWorkbenchInSingleViews(view: ViewDef) {
  const single = view.kind === 'single';
  useEffect(() => {
    suspendWorkbench(single);
  }, [single]);
}

/** The tools outside the workbench that a view hides: every one in a single view, else those it does not accept. */
function hiddenDocks(viewDef: ViewDef) {
  return {
    hidesTerminal: !viewAcceptsTool(viewDef, 'terminal'),
  };
}

/** The open thread in the center, hidden under other content; not built while a popup shows it. */
function CenterThread({
  center,
  threadId,
  onReady,
  covered,
}: {
  center: CenterContentKind;
  threadId: string | null;
  onReady: () => void;
  covered: boolean;
}) {
  if (center === 'popup') return null;
  return (
    <Suspense>
      <div className={cn('flex min-h-0 min-w-0 flex-1', center !== 'thread' && 'hidden')}>
        <ThreadProvider threadId={threadId}>
          <ThreadView onReady={onReady} covered={covered} />
        </ThreadProvider>
      </div>
    </Suspense>
  );
}

/** The thread opened from the kanban board or the factory queue, in a popup over it. */
function BoardThread({
  shown,
  threadId,
  onReady,
}: {
  shown: boolean;
  threadId: string | null;
  onReady: () => void;
}) {
  if (!shown) return null;
  return (
    <BoardThreadPopup>
      <ThreadPanel showHeader>
        <ErrorBoundary area="main-content">
          <Suspense fallback={<LoadingState testId="board-thread-popup-loading" />}>
            <ThreadProvider threadId={threadId}>
              <ThreadView onReady={onReady} />
            </ThreadProvider>
          </Suspense>
        </ErrorBoundary>
      </ThreadPanel>
    </BoardThreadPopup>
  );
}

/** The center: a single view over it, else the grid, else the open thread. */
const CenterContent = memo(function CenterContent({
  center,
  displayThreadId,
  onPrimaryViewReady,
  boardCoversCenter,
}: {
  center: CenterContentKind;
  displayThreadId: string | null;
  onPrimaryViewReady: () => void;
  boardCoversCenter: boolean;
}) {
  const keepsGrid = useHasBeenTrue(center === 'grid');
  return (
    <div className="relative flex h-full w-full">
      <ErrorBoundary area="main-content">
        {/* Overlay views — same priority cascade as before. Wrapped in its
        own Suspense so a lazy overlay's first-load suspension does not
        unmount the persistent ThreadView below. */}
        {center === 'overlay' && (
          <Suspense>
            <div className="absolute inset-0 z-10 flex">
              <FullScreenViewContent />
            </div>
          </Suspense>
        )}

        {/* ThreadView stays mounted under any overlay so returning from
        Settings/Analytics/etc. is instant (no message refetch / Monaco
        / syntax-highlight re-render). Hidden via display:none when an
        overlay is active. */}
        {/* The grid stays mounted (hidden) once opened, like the thread below. */}
        {keepsGrid && (
          <Activity mode={center === 'grid' ? 'visible' : 'hidden'}>
            <Suspense>
              <div className="flex min-h-0 min-w-0 flex-1">
                <LiveColumnsView />
              </div>
            </Suspense>
          </Activity>
        )}
        <CenterThread
          center={center}
          threadId={displayThreadId}
          onReady={onPrimaryViewReady}
          covered={boardCoversCenter}
        />
      </ErrorBoundary>
    </div>
  );
});

/** The center panel: the runner banner over the thread panel. */
function CenterPanel({
  showsThreadHeader,
  children,
}: {
  showsThreadHeader: boolean;
  children: ReactNode;
}) {
  return (
    <SidebarInset {...centerPanelAttr} className="relative flex h-full flex-col overflow-clip">
      <ErrorBoundary area="runner-onboarding">
        {/* The runner status arrives after the primary layout. Keep its banner
      out of normal flow so it cannot resize the Dockview and cause CLS. */}
        <div
          className={cn(
            'pointer-events-none absolute inset-x-0 z-20',
            showsThreadHeader ? 'top-12' : 'top-0',
          )}
        >
          <div className="pointer-events-auto">
            <RunnerOnboardingBanner />
          </div>
        </div>
      </ErrorBoundary>
      <div className="relative flex min-h-0 flex-1 overflow-clip">
        <ThreadPanel showHeader={showsThreadHeader}>{children}</ThreadPanel>
      </div>
    </SidebarInset>
  );
}

export function App() {
  useAppScrollLock();
  useDesktopTitleBar();

  const [primaryViewReady, setPrimaryViewReady] = useState(false);
  const markPrimaryViewReady = useCallback(() => setPrimaryViewReady(true), []);

  const loadScratchThreads = useThreadStore((s) => s.loadScratchThreads);
  const loadSharedThreads = useThreadStore((s) => s.loadSharedThreads);
  const reviewPaneWidth = useUIStore((s) => s.reviewPaneWidth);
  const liveColumnsOpen = useGridOpen();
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

  // --- Right panel layout ---
  // The active view (openspec `composed-views`) decides what fills the center
  // and whether the tools stay around it.
  const activeView = useActiveView();
  const leftView = useLeftView();
  const { overlayBoard, boardFillingWindow, boardCoversCenter, threadInPopup } = boardOverlayOf(
    activeView,
    leftView.view,
  );
  // What fills the center: a single view or the tests (which also hide the navigator) over it, else the grid, else the thread.
  const center = centerContentOf(activeView, liveColumnsOpen, threadInPopup);
  // Note: right-pane resize is now handled by dockview's panel splitters.

  // Browser annotator panel — now lives as a native dockview panel; resize
  // and persistence are handled by dockview's splitter + storage.
  useBrowserPanelThreadSync(effectiveId);
  useBrowserTabSync();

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

  // Terminals live as native dockview tabs below the center pane.
  const terminalDockview = useTerminalDockview();

  // --- Dockview panels ---

  const leftPanel = <LeftSidebar />;
  // The user hid the left pane from the global sidebar (`PaneToggles`).
  const navigatorHidden = useNavigatorStore((s) => s.hidden);

  // A single view takes the whole window, with no tools around it; a composed
  // view shows only the docks it accepts (openspec `composed-views`). Each
  // composed view keeps its own docks across visits.
  useViewWorkspaces();
  const viewDef = activeView.def;
  const { hidesTerminal } = hiddenDocks(viewDef);
  // Whether the git tools have a thread with git or a project to show.
  const reviewHasContext = activeThreadCanShowGit || hasSelectedProject;
  useSuspendWorkbenchInSingleViews(viewDef);
  const { t } = useTranslation();
  const workbench: WorkbenchToolsSpec = {
    tools: WORKBENCH_TOOLS,
    title: (toolId) => {
      const tool = findTool(toolId);
      return tool ? t(tool.titleKey, tool.titleFallback) : toolId;
    },
    newTabTitle: t('workbench.newTab', 'New tab'),
    renderLauncher: (panelId) => <ToolLauncher panelId={panelId} />,
    render: (toolId, instanceId) => (
      <WorkbenchToolPanel
        toolId={toolId}
        instanceId={instanceId}
        view={viewDef}
        ready={primaryViewReady}
        hasContext={reviewHasContext}
        hasThreadGit={activeThreadCanShowGit}
      />
    ),
  };

  const threadContent = (
    <CenterContent
      center={center}
      displayThreadId={displayThreadId}
      onPrimaryViewReady={markPrimaryViewReady}
      boardCoversCenter={boardCoversCenter}
    />
  );

  const centerPanel = (
    <CenterPanel showsThreadHeader={center === 'thread'}>{threadContent}</CenterPanel>
  );

  return (
    <SidebarProvider
      defaultOpen={true}
      // `clip`, not `hidden`: a hidden box still scrolls on focus or scrollIntoView,
      // which shifted the whole shell up (see `app-shell-scroll-lock` in globals.css).
      className="h-[calc(100dvh-var(--titlebar-height))] min-h-0 overflow-clip"
    >
      {/* The global sidebar: project, views, preferences and user (openspec `composed-views`). */}
      <ErrorBoundary area="app-sidebar">
        <GlobalSidebar />
      </ErrorBoundary>
      <ThreadProvider threadId={effectiveId}>
        <div className="flex min-h-0 flex-1 overflow-clip" data-testid="main-panel-group">
          <div className="relative flex min-h-0 min-w-0 flex-1">
            <ReviewPaneStateProvider>
              <SidebarAwareDockview
                leftPanel={leftPanel}
                centerPanel={centerPanel}
                workbench={workbench}
                initialRightWidth={Math.round(window.innerWidth * (reviewPaneWidth / 100))}
                terminalDockview={terminalDockview}
                hidesTerminal={hidesTerminal}
                hideLeftPane={!showsNavigator(activeView) || navigatorHidden}
              />
            </ReviewPaneStateProvider>
            <BoardOverlays
              active={overlayBoard}
              fillsWindow={boardFillingWindow !== null}
              inert={threadInPopup}
              views={LEFT_SIDEBAR_VIEWS}
              fallback={BOARD_FALLBACK}
            />
            <BoardThread
              shown={threadInPopup}
              threadId={displayThreadId}
              onReady={markPrimaryViewReady}
            />
          </div>
        </div>

        {/* Global overlays — kept inside ThreadProvider so dialogs that read
          thread context (e.g. FileSearchDialog → useThreadWorktreePath) work. */}
        <OverlayDialogs />
      </ThreadProvider>
    </SidebarProvider>
  );
}

/** The dockview of the window, with the active view's navigator on the left
 *  (shown only for views that have one; nothing else opens or closes it). */
function SidebarAwareDockview({
  leftPanel,
  centerPanel,
  workbench,
  initialRightWidth,
  terminalDockview,
  hidesTerminal,
  hideLeftPane,
}: {
  leftPanel: ReactNode;
  centerPanel: ReactNode;
  /** The right workbench's tools (openspec `unified-tool-workbench`). */
  workbench: WorkbenchToolsSpec;
  initialRightWidth: number;
  terminalDockview: ReturnType<typeof useTerminalDockview>;
  /** The active view shows no terminal (a single view, or one that does not accept it). */
  hidesTerminal: boolean;
  hideLeftPane: boolean;
}) {
  // The board and the factory queue need more room than the thread list: each keeps its width.
  const leftView = useLeftView();
  const leftWidthMode = LEFT_WIDTH_BY_MODE[leftView.view];

  return (
    <DockviewLayout
      left={leftPanel}
      center={centerPanel}
      workbench={workbench}
      initialRightWidth={initialRightWidth}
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
      initialLeftWidth={DEFAULT_SIDEBAR_WIDTH}
      leftWidthMode={leftWidthMode}
    />
  );
}
