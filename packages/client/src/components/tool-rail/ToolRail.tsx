import { FlaskConical, Globe, Monitor, Terminal } from 'lucide-react';
import { memo, startTransition, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';

import { Button } from '@/components/ui/button';
import { ShortcutHint } from '@/components/ui/kbd';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useProjects } from '@/data/projects/hooks';
import { useActiveView } from '@/hooks/use-active-view';
import { usePanelParam } from '@/hooks/use-panel-param';
import { usePreviewWindow } from '@/hooks/use-preview-window';
import { useRightPaneProjectId } from '@/hooks/use-right-pane-target';
import { useViewSwitch } from '@/hooks/use-view-switch';
import * as variant from '@/lib/thread-variant';
import {
  TOOL_DOCKS,
  type DockOwner,
  type ToolDockDef,
  type ToolPanelContext,
  findToolPanel,
  type ToolPanelDef,
} from '@/lib/tool-panels/registry';
import { cn } from '@/lib/utils';
import { viewAcceptsDock } from '@/lib/views/registry';
import { useAuthStore } from '@/stores/auth-store';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';
import { useDesktopPanelStore } from '@/stores/desktop-panel-store';
import { closeDock, isDockOpen, openDock } from '@/stores/dock-state';
import { useFilesPanelStore } from '@/stores/files-panel-store';
import { useLanesPanelStore } from '@/stores/lanes-panel-store';
import { useTerminalStore } from '@/stores/terminal-store';
import { useThreadId, useThreadSelector, useThreadWorktreePath } from '@/stores/thread-context';
import { selectRightPanel, useUIStore } from '@/stores/ui-store';
import { useWorkbenchStore } from '@/stores/workbench-store';

/** The docks with a rail icon; the others open from elsewhere (the thread's ⋮ menu). */
const RAIL_DOCKS = TOOL_DOCKS.filter((dock) => dock.inRail);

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
  const view = useActiveView().def;
  const board = view.kind === 'composed' && view.board;
  return { hasThread: !!threadId, projectId, scratch, canShowGit, canShowComments, board };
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
          // The right panels map onto workbench tool tabs (openspec `unified-tool-workbench`).
          if (active) closeDock(panel.id, { projectId: null });
          else openDock(panel.id, { projectId: null });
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

/** The docks whose store keeps only their open flag: each its own panel with a tab. */
const OPEN_FLAG_DOCKS: Partial<Record<DockOwner, typeof useFilesPanelStore>> = {
  lanes: useLanesPanelStore,
  files: useFilesPanelStore,
};

/** The icon of a dock with its own open-flag store (Factory lanes, Files). */
function OpenFlagDockButton({
  dock,
  store,
  disabled,
}: {
  dock: ToolDockDef;
  store: typeof useFilesPanelStore;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  // `store` is the zustand store, read through `useStore`: calling it as
  // `store(selector)` hides the hook from React Compiler, which then memoizes
  // the call and renders fewer hooks than the first render.
  const open = useStore(store, (s) => s.open);
  const toggle = useStore(store, (s) => s.toggle);
  const title = t(dock.titleKey, dock.titleFallback);
  const Icon = dock.icon;
  return (
    <RailButton
      active={!disabled && open}
      testId={`tool-rail-${dock.id}`}
      ariaLabel={title}
      disabled={disabled}
      onClick={() => startTransition(toggle)}
      label={
        dock.altKey ? (
          <ShortcutHint label={title} keys={['Alt', dock.altKey.toUpperCase()]} />
        ) : (
          title
        )
      }
    >
      <Icon className="icon-base" />
    </RailButton>
  );
}

/** The Desktop dock: what the thread's agent does on the user's desktop, and the live screen. */
function DesktopButton({ disabled }: { disabled?: boolean }) {
  const { t } = useTranslation();
  const open = useDesktopPanelStore((s) => s.open);
  const setOpen = useDesktopPanelStore((s) => s.setOpen);
  const title = t('desktopPanel.title', 'Desktop');
  return (
    <RailButton
      active={open}
      testId="tool-rail-desktop"
      ariaLabel={title}
      disabled={disabled}
      onClick={() => setOpen(!open)}
      label={title}
    >
      <Monitor className="icon-base" />
    </RailButton>
  );
}

/**
 * The test runner. It fills the navigator and the main dock as a view of its
 * own (`?panel=tests`), so the icon goes through the view switcher: it opens
 * the tests, and pressed again goes back to the threads.
 */
function TestsButton({ disabled }: { disabled?: boolean }) {
  const { t } = useTranslation();
  const { active, open } = useViewSwitch();
  const isOpen = active === 'tests';
  const title = t('tests.title', 'Tests');
  return (
    <RailButton
      active={isOpen}
      testId="tool-rail-tests"
      ariaLabel={title}
      // Never disabled while open, so the tests can always be left from here.
      disabled={disabled && !isOpen}
      onClick={() => open(isOpen ? 'threads' : 'tests')}
      label={title}
    >
      <FlaskConical className="icon-base" />
    </RailButton>
  );
}

/** One dock's rail icon, drawn by the store that keeps its open state. */
function DockButton({
  dock,
  ctx,
  noTools,
  threadId,
}: {
  dock: ToolDockDef;
  ctx: ToolPanelContext;
  noTools: boolean;
  threadId: string | null | undefined;
}) {
  // A view-wide dock (the factory's lanes) needs no thread or project.
  const disabled = (noTools && !dock.viewWide) || !dock.isAvailable(ctx);
  const openFlagStore = OPEN_FLAG_DOCKS[dock.owner];
  if (openFlagStore) {
    return <OpenFlagDockButton dock={dock} store={openFlagStore} disabled={disabled} />;
  }
  switch (dock.owner) {
    case 'panels': {
      const panel = findToolPanel(dock.id);
      if (!panel) return null;
      return (
        <PanelButton
          panel={panel}
          active={!disabled && isDockOpen(panel.id, { projectId: ctx.projectId })}
          disabled={disabled}
        />
      );
    }
    case 'tests':
      return <TestsButton disabled={disabled} />;
    case 'terminal':
      return <TerminalButton projectId={ctx.projectId ?? ''} disabled={disabled} />;
    case 'browser':
      return <BrowserButton disabled={noTools || !(threadId || ctx.projectId)} />;
    case 'desktop':
      return <DesktopButton disabled={disabled} />;
  }
}

/**
 * The tool rail (openspec `tool-panels`, `composed-views`): a column of icons
 * at the right edge of the window, holding only tool docks: the ones the
 * active view accepts, from the dock catalog. The panel icons open, switch or
 * close the right panel; below them, the factory's lanes, the files, the tests, the terminal, the browser and the desktop. The views are in the global sidebar.
 * Rendered inside a `ThreadProvider` for the thread the right pane acts on.
 */
export const ToolRail = memo(function ToolRail({
  className,
  viewsOnly = false,
}: {
  className?: string;
  /** Nothing to act on (no thread and no selected project): the dock icons stay, disabled. */
  viewsOnly?: boolean;
}) {
  const ctx = useToolPanelContext();
  const threadStatus = useThreadSelector((thread) => thread?.status);
  // Re-render when a right panel or a workbench tool opens or closes; DockButton reads them.
  useUIStore(selectRightPanel);
  useWorkbenchStore((s) => s.openPanelIds);
  const threadId = useThreadId();
  // The rail keeps one shape: every icon is always there, and one that does
  // not apply (a scratch thread's review, a thread still setting up) is
  // disabled. Adding and removing icons made the rail jump on every switch.
  const noTools = viewsOnly || threadStatus === 'setting_up';
  // The dock icons follow the active view (openspec `composed-views`): only
  // the docks it accepts, and none in a single view.
  const activeView = useActiveView().def;
  const singleView = activeView.kind === 'single';
  const railDocks = RAIL_DOCKS.filter((dock) => viewAcceptsDock(activeView, dock.id));
  const dockButton = (dock: ToolDockDef) => (
    <DockButton key={dock.id} dock={dock} ctx={ctx} noTools={noTools} threadId={threadId} />
  );
  const byId = (id: ToolDockDef['id']) => railDocks.find((dock) => dock.id === id);
  const lanes = byId('lanes');
  const files = byId('files');
  const tests = byId('tests');
  const terminal = byId('terminal');
  const browser = byId('browser');
  const desktop = byId('desktop');

  return (
    <nav
      aria-label="Tools"
      data-testid="tool-rail"
      className={cn(
        // `relative z-10`: the open right pane (dockview, absolutely placed)
        // reaches the rail's edge and painted over its left border.
        'tool-rail right-panel-surface bg-sidebar border-border relative z-10 flex w-10 shrink-0 flex-col items-center gap-1 border-l py-2',
        className,
      )}
    >
      {!singleView && (
        <>
          {railDocks.filter((dock) => dock.owner === 'panels').map(dockButton)}
          {lanes && dockButton(lanes)}
          {files && dockButton(files)}
          {tests && dockButton(tests)}
          {terminal && dockButton(terminal)}
          {browser && dockButton(browser)}
          {desktop && dockButton(desktop)}
        </>
      )}
    </nav>
  );
});
