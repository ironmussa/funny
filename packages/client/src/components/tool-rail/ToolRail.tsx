import {
  BarChart3,
  Columns3,
  Factory,
  FlaskConical,
  Globe,
  Inbox,
  LayoutGrid,
  MessagesSquare,
  Terminal,
  type LucideIcon,
} from 'lucide-react';
import { memo, startTransition, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';

import { StartupCommandsPopover } from '@/components/thread/header/StartupCommandsPopover';
import { Button } from '@/components/ui/button';
import { ShortcutHint } from '@/components/ui/kbd';
import { Separator } from '@/components/ui/separator';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAutomationInbox } from '@/data/automations/hooks';
import { useProjects } from '@/data/projects/hooks';
import { useLeftView } from '@/hooks/use-left-view';
import { usePanelParam } from '@/hooks/use-panel-param';
import { usePreviewWindow } from '@/hooks/use-preview-window';
import { useRightPaneProjectId } from '@/hooks/use-right-pane-target';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { LEFT_VIEW_ROUTES, withLeftView, type LeftView } from '@/lib/left-view';
import { scopedViewPath } from '@/lib/project-scope';
import * as variant from '@/lib/thread-variant';
import { TOOL_PANELS, type ToolPanelContext, type ToolPanelDef } from '@/lib/tool-panels/registry';
import { buildPath } from '@/lib/url';
import { cn, resolveThreadBranch } from '@/lib/utils';
import { useAuthStore } from '@/stores/auth-store';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';
import { useTerminalStore } from '@/stores/terminal-store';
import { useThreadId, useThreadSelector, useThreadWorktreePath } from '@/stores/thread-context';
import { useThreadHistoryStore } from '@/stores/thread-history-store';
import { selectRightPanel, useUIStore } from '@/stores/ui-store';

/** The panels with a rail icon; the others open from elsewhere (the thread's ⋮ menu). */
const RAIL_PANELS = TOOL_PANELS.filter((panel) => panel.inRail);

/** What the registry's availability rules need, for the thread the rail acts on. */
function useToolPanelContext(): ToolPanelContext {
  const threadId = useThreadId();
  const projectId = useRightPaneProjectId();
  const selfUserId = useAuthStore((s) => s.user?.id ?? null);
  const scratch = useThreadSelector((thread) => variant.isScratch(thread));
  const canShowGit = useThreadSelector(
    (thread) =>
      variant.canDoGitOps(thread) &&
      !(
        !!selfUserId &&
        variant.isReadOnlyShare(thread, selfUserId) &&
        !variant.canViewGitShare(thread, selfUserId)
      ),
  );
  const canShowComments = useThreadSelector((thread) => variant.canShowComments(thread));
  return { hasThread: !!threadId, projectId, scratch, canShowGit, canShowComments };
}

interface RailButtonProps {
  active: boolean;
  children: ReactNode;
  disabled?: boolean;
  /** The accessible name; `label` is the tooltip and may add a shortcut. */
  ariaLabel: string;
  label: ReactNode;
  onClick: () => void;
  testId: string;
}

function RailButton({
  active,
  ariaLabel,
  children,
  disabled,
  label,
  onClick,
  testId,
}: RailButtonProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant={active ? 'active' : 'muted'}
          size="icon-sm"
          onClick={onClick}
          disabled={disabled}
          aria-pressed={active}
          aria-label={ariaLabel}
          data-testid={testId}
          className="relative"
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="left">{label}</TooltipContent>
    </Tooltip>
  );
}

/** A count badge: up to 99, then "99+". */
const countLabel = (count: number) => (count > 99 ? '99+' : count);

function PanelButton({
  panel,
  active,
  disabled,
}: {
  panel: ToolPanelDef;
  active: boolean;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const togglePanel = useUIStore((s) => s.togglePanel);
  const setPanelParam = usePanelParam();
  const title = t(panel.titleKey, panel.titleFallback);
  const Icon = panel.icon;
  return (
    <RailButton
      active={active}
      testId={`tool-rail-${panel.id}`}
      ariaLabel={title}
      disabled={disabled}
      onClick={() =>
        startTransition(() => {
          togglePanel(panel.id);
          setPanelParam(active ? null : panel.id);
        })
      }
      label={
        panel.altKey ? (
          <ShortcutHint label={title} keys={['Alt', panel.altKey.toUpperCase()]} />
        ) : (
          title
        )
      }
    >
      <Icon className="icon-base" />
    </RailButton>
  );
}

function TestsButton({ disabled }: { disabled?: boolean }) {
  const { t } = useTranslation();
  const testRunnerOpen = useUIStore((s) => s.testRunnerOpen);
  const setTestRunnerOpen = useUIStore((s) => s.setTestRunnerOpen);
  const setPanelParam = usePanelParam();
  return (
    <RailButton
      active={testRunnerOpen}
      testId="tool-rail-tests"
      ariaLabel={t('tests.title', 'Tests')}
      disabled={disabled}
      onClick={() =>
        startTransition(() => {
          const opening = !testRunnerOpen;
          setTestRunnerOpen(opening);
          setPanelParam(opening ? 'tests' : null);
        })
      }
      label={t('tests.title', 'Tests')}
    >
      <FlaskConical className="icon-base" />
    </RailButton>
  );
}

function TerminalButton({ projectId, disabled }: { projectId: string; disabled?: boolean }) {
  const { t } = useTranslation();
  const worktreePath = useThreadWorktreePath();
  const projects = useProjects();
  const { isTauri } = usePreviewWindow();
  const visible = useTerminalStore((s) => s.panelVisibleByProject[projectId] ?? false);
  const hasTabs = useTerminalStore((s) => s.tabs.some((tab) => tab.projectId === projectId));
  const addTab = useTerminalStore((s) => s.addTab);
  const setPanelVisible = useTerminalStore((s) => s.setPanelVisible);
  const toggleTerminalPanel = useTerminalStore((s) => s.togglePanel);
  return (
    <RailButton
      active={visible}
      testId="tool-rail-terminal"
      ariaLabel={t('terminal.toggle', 'Toggle Terminal')}
      disabled={disabled}
      onClick={() => {
        if (hasTabs || visible) {
          toggleTerminalPanel(projectId);
          return;
        }
        const project = projects.find((p) => p.id === projectId);
        addTab({
          id: crypto.randomUUID(),
          label: 'Terminal 1',
          cwd: worktreePath || project?.path || 'C:\\',
          alive: true,
          projectId,
          type: isTauri ? undefined : 'pty',
        });
        setPanelVisible(projectId, true);
      }}
      label={<ShortcutHint label={t('terminal.toggle', 'Toggle Terminal')} keys={['Ctrl', '`']} />}
    >
      <Terminal className="icon-base" />
    </RailButton>
  );
}

function BrowserButton({ disabled }: { disabled?: boolean }) {
  const { t } = useTranslation();
  const open = useBrowserPanelStore((s) => s.open);
  const togglePanel = useBrowserPanelStore((s) => s.togglePanel);
  return (
    <RailButton
      active={open}
      testId="tool-rail-browser"
      ariaLabel={t('preview.browser')}
      disabled={disabled}
      onClick={togglePanel}
      label={t('preview.browser')}
    >
      <Globe className="icon-base" />
    </RailButton>
  );
}

/** The views the left sidebar can show, in rail order. */
const LEFT_VIEWS: readonly {
  mode: LeftView;
  icon: LucideIcon;
  labelKey: string;
  labelFallback: string;
}[] = [
  {
    mode: 'threads',
    icon: MessagesSquare,
    labelKey: 'sidebar.threadsView',
    labelFallback: 'Threads',
  },
  { mode: 'kanban', icon: Columns3, labelKey: 'sidebar.kanbanView', labelFallback: 'Kanban' },
  { mode: 'factory', icon: Factory, labelKey: 'sidebar.factory', labelFallback: 'Factory queue' },
];

/**
 * Where leaving the grid lands: the thread that was open before it (the grid
 * has no thread in its URL), so the center is not left empty.
 */
function pathBehindGrid(): string {
  const last = useThreadHistoryStore.getState().past.at(-1);
  if (!last) return '/';
  return variant.getThreadRoute({
    id: last.threadId,
    projectId: last.projectId,
    isScratch: last.isScratch,
  });
}

/**
 * Changes the left view, through the URL (`lib/left-view.ts`), so the back
 * button undoes it. The board, the queue and the inbox open alone on their own
 * route. Going back to the thread list keeps the open thread (the `left`
 * parameter goes); from a view with no thread in its URL (a full-window view,
 * the grid) it goes to the thread that was open before.
 */
function useShowLeftView(): (view: LeftView) => void {
  const navigate = useStableNavigate();
  const { pathname, search } = useLocation();
  const { fillsWindow } = useLeftView();
  const gridOpen = useUIStore((s) => s.liveColumnsOpen);
  const setLiveColumnsOpen = useUIStore((s) => s.setLiveColumnsOpen);
  return (view) => {
    // The grid's flag and the URL change in the same click (see PageButton).
    if (gridOpen) setLiveColumnsOpen(false);
    // The board, the queue and the inbox open on the project picked in the sidebar.
    if (view !== 'threads') {
      const projectId = useSidebarProjectStore.getState().projectId;
      navigate(buildPath(scopedViewPath(LEFT_VIEW_ROUTES[view], projectId)));
    } else if (fillsWindow || gridOpen) navigate(buildPath(pathBehindGrid()));
    else navigate(withLeftView(`${pathname}${search}`, null));
  };
}

/**
 * Shows one view on the left: the thread list, the kanban board or the factory
 * queue. Pressing the active board or queue goes back to the thread list. The
 * board and the queue open alone, filling the window with no thread; a thread
 * opened from them shows them in the sidebar beside it.
 */
function LeftViewButton({
  view,
  onShowSidebar,
}: {
  view: (typeof LEFT_VIEWS)[number];
  onShowSidebar?: () => void;
}) {
  const { t } = useTranslation();
  const showLeftView = useShowLeftView();
  const current = useLeftView().view;
  // The views are one choice: while the grid is shown, none of these is lit.
  const gridOpen = useUIStore((s) => s.liveColumnsOpen);
  const active = !gridOpen && current === view.mode;
  const label = t(view.labelKey, view.labelFallback);
  const Icon = view.icon;
  return (
    <RailButton
      active={active}
      testId={`tool-rail-${view.mode}`}
      ariaLabel={label}
      onClick={() => {
        if (active && view.mode === 'threads') return;
        showLeftView(active ? 'threads' : view.mode);
        if (!active) onShowSidebar?.();
      }}
      label={label}
    >
      <Icon className="icon-base" />
    </RailButton>
  );
}

/**
 * Opens the automation inbox, which fills the window beside the rail. A thread
 * opened from it shows the inbox as a column beside the thread (like the
 * factory queue). Pressing the button while the inbox shows closes it: back to
 * the thread list. The badge counts the pending runs; the app shell polls them
 * (`useAutomationInboxPolling`).
 */
function InboxButton() {
  const { t } = useTranslation();
  const showLeftView = useShowLeftView();
  const active = useLeftView().view === 'inbox';
  const { pendingCount } = useAutomationInbox();
  const label = t('automationInbox.title', 'Automation Inbox');
  return (
    <RailButton
      active={active}
      testId="tool-rail-inbox"
      ariaLabel={label}
      onClick={() => showLeftView(active ? 'threads' : 'inbox')}
      label={label}
    >
      <Inbox className="icon-base" />
      {pendingCount > 0 && (
        <span
          className="text-3xs absolute -top-0.5 -right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-white px-0.5 leading-none font-medium text-black"
          data-testid="tool-rail-inbox-badge"
        >
          {countLabel(pendingCount)}
        </span>
      )}
    </RailButton>
  );
}

interface RailPage {
  id: 'grid' | 'analytics';
  path: string;
  icon: LucideIcon;
  labelKey: string;
  labelFallback: string;
}

/** The thread grid: a view, so it sits with the sidebar views. */
const GRID_PAGE: RailPage = {
  id: 'grid',
  path: '/grid',
  icon: LayoutGrid,
  labelKey: 'sidebar.grid',
  labelFallback: 'Grid',
};

const ANALYTICS_PAGE: RailPage = {
  id: 'analytics',
  path: '/analytics',
  icon: BarChart3,
  labelKey: 'sidebar.analytics',
  labelFallback: 'Analytics',
};

/**
 * Opens a page (the thread grid, analytics) through its URL. Pressing
 * analytics again while it is open goes back home; the grid is a view like the
 * thread list, so pressing it while it is shown does nothing.
 *
 * The grid's open flag is set in the same click as the URL: the route sync
 * would only set it after a render in which the URL (`/grid`, no thread) and
 * the flag (closed) disagree, and in that render the app follows no thread, so
 * the rail's thread tools vanish and come back.
 */
function PageButton({ page }: { page: RailPage }) {
  const { t } = useTranslation();
  const navigate = useStableNavigate();
  const active = useUIStore((s) => (page.id === 'grid' ? s.liveColumnsOpen : s.analyticsOpen));
  const setLiveColumnsOpen = useUIStore((s) => s.setLiveColumnsOpen);
  const label = t(page.labelKey, page.labelFallback);
  const Icon = page.icon;
  return (
    <RailButton
      active={active}
      testId={`tool-rail-${page.id}`}
      ariaLabel={label}
      onClick={() => {
        if (page.id === 'grid') {
          if (active) return;
          // The grid is its own view, with the thread list beside it (`/grid` names no left view).
          setLiveColumnsOpen(true);
        }
        // Analytics opens on the project picked in the sidebar; the grid shows every project.
        const projectId =
          page.id === 'analytics' ? useSidebarProjectStore.getState().projectId : null;
        navigate(buildPath(active ? '/' : scopedViewPath(page.path, projectId)));
      }}
      label={label}
    >
      <Icon className="icon-base" />
    </RailButton>
  );
}

/**
 * The tool rail (openspec `tool-panels`): a column of icons at the right edge
 * of the window. The panel icons come from the registry and open, switch or
 * close the right panel; below them, the test runner, terminal, startup
 * commands and browser;
 * then the views (thread list, kanban board and factory queue in the left
 * sidebar, and the full-screen thread grid); last, the automation inbox and
 * analytics.
 * Rendered inside a `ThreadProvider` for the thread the right pane acts on.
 */
export const ToolRail = memo(function ToolRail({
  className,
  viewsOnly = false,
  onShowSidebar,
}: {
  className?: string;
  /** Expands the left sidebar when one of its views is chosen. */
  onShowSidebar?: () => void;
  /** Nothing to act on (no thread and no selected project): only the view
   *  toggles work. */
  viewsOnly?: boolean;
}) {
  const ctx = useToolPanelContext();
  const threadStatus = useThreadSelector((thread) => thread?.status);
  const rightPanel = useUIStore(selectRightPanel);
  const threadId = useThreadId();
  const threadBranch = useThreadSelector((thread) =>
    thread ? resolveThreadBranch(thread) : undefined,
  );
  // The rail keeps one shape: every icon is always there, and one that does
  // not apply (a scratch thread's review, a thread still setting up) is
  // disabled. Adding and removing icons made the rail jump on every switch.
  const noTools = viewsOnly || threadStatus === 'setting_up';
  const noProjectTools = noTools || ctx.scratch || !ctx.projectId;

  return (
    <nav
      aria-label="Tools"
      data-testid="tool-rail"
      className={cn(
        'bg-sidebar border-border flex w-10 shrink-0 flex-col items-center gap-1 border-l py-2',
        className,
      )}
    >
      {RAIL_PANELS.map((panel) => {
        const disabled = noTools || !panel.isAvailable(ctx);
        return (
          <PanelButton
            key={panel.id}
            panel={panel}
            active={!disabled && rightPanel === panel.id}
            disabled={disabled}
          />
        );
      })}
      <Separator className="my-1 w-6" />
      <TestsButton disabled={noProjectTools} />
      <TerminalButton projectId={ctx.projectId ?? ''} disabled={noProjectTools} />
      <StartupCommandsPopover
        projectId={ctx.projectId ?? ''}
        threadId={threadId ?? undefined}
        worktreeBranch={threadBranch ?? undefined}
        disabled={noProjectTools}
      />
      <BrowserButton disabled={noTools || !(threadId || ctx.projectId)} />
      <Separator className="my-1 w-6" />
      {LEFT_VIEWS.map((view) => (
        <LeftViewButton key={view.mode} view={view} onShowSidebar={onShowSidebar} />
      ))}
      <PageButton page={GRID_PAGE} />
      <Separator className="my-1 w-6" />
      <InboxButton />
      <PageButton page={ANALYTICS_PAGE} />
    </nav>
  );
});
