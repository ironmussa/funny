import { type DockviewApi, DockviewReact, type DockviewReadyEvent } from 'dockview-react';
import { useTheme } from 'next-themes';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

import { PortalContainerScope } from '@/components/ui/portal-container';
import {
  TOOL_PANEL_COMPONENT,
  createDockviewWorkbenchDock,
} from '@/components/workbench/dockview-workbench-dock';
import {
  attachWorkbenchDock,
  enableWorkbench,
  isLauncherPanelId,
  toolOfPanelId,
  type WorkbenchDock,
} from '@/components/workbench/workbench-controller';
import { WorkbenchToolTab } from '@/components/workbench/WorkbenchToolTab';
import type { ToolId } from '@/lib/tool-panels/registry';
import { useWorkbenchStore } from '@/stores/workbench-store';
import 'dockview-react/dist/styles/dockview.css';

import {
  BottomHeaderActionsProvider,
  LeftHeaderActions,
  PrefixHeaderActions,
  RightHeaderActions,
} from './dockview/BottomHeaderActions';
import {
  PANEL_CENTER,
  PANEL_LEFT,
  PANEL_TOP,
  STORAGE_KEY_LEFT_WIDTH,
  STORAGE_KEY_RIGHT_WIDTH,
  bottomPanelId,
} from './dockview/layout-ids';
import { readStoredSize } from './dockview/layout-storage';
import { DockPanelVisibleContext } from './dockview/panel-visibility';
import { dockviewThemeFor } from './dockview/theme';
import type { BottomTabSpec } from './dockview/types';
import { useKeepDockWidthsOnGridResize } from './dockview/use-keep-dock-widths';
import { useKeepScrollPositions } from './dockview/use-keep-scroll-positions';
import { useLayoutBottomPaneSync } from './dockview/use-layout-bottom-pane-sync';
import { useLayoutPanelOps } from './dockview/use-layout-panel-ops';
import { useLayoutPropRefs } from './dockview/use-layout-prop-refs';
import { useLayoutReady } from './dockview/use-layout-ready';
import { useLeftPaneSync } from './dockview/use-left-pane-sync';
import { type LeftWidthMode, useLeftWidthMode } from './dockview/use-left-width-mode';
import { usePanelHosts } from './dockview/use-panel-hosts';

/** The right workbench's tools (openspec `unified-tool-workbench`). */
export type WorkbenchToolsSpec = {
  /** The tools the workbench owns; the others still open through their own stores. */
  tools: readonly ToolId[];
  /** What a tool tab shows; called on every render, so it may read the latest state. */
  render: (toolId: ToolId, instanceId: string | undefined) => ReactNode;
  title: (toolId: ToolId) => string;
  /** A New tab: the launcher. */
  renderLauncher: (panelId: string) => ReactNode;
  newTabTitle: string;
};

type DockviewLayoutProps = {
  /** The workbench: tool tabs opened through the workbench controller. */
  workbench?: WorkbenchToolsSpec;
  left: ReactNode;
  center: ReactNode;
  /** Top slot — rendered inside a dockview edge group docked to the top of
   *  the shell's middle column, so it spans the full width across center +
   *  right pane (but NOT over the left sidebar, which is its own edge
   *  group). Pass undefined to skip creating the edge group entirely. */
  top?: ReactNode;
  /** Height of the top edge group in px. Default 48 to match a typical
   *  app header (h-12). */
  topHeight?: number;
  /** Dynamic tab group docked below center (e.g. terminals).
   *  Each tab is closeable via dockview's native X. */
  bottomTabs?: BottomTabSpec[];
  activeBottomTab?: string;
  onActiveBottomTabChange?: (id: string) => void;
  /** User clicked the tab's native X (or programmatic close). */
  onBottomTabClose?: (id: string) => void;
  /** User dragged tabs to reorder — receives the new ordered ids. */
  onBottomTabsReorder?: (orderedIds: string[]) => void;
  bottomPaneOpen?: boolean;
  /** Whether the left sidebar edge group is expanded. Defaults to true.
   *  Flipping collapses/expands the left edge group in place. */
  leftPaneOpen?: boolean;
  /** Custom React node rendered at the far left of the bottom group's header,
   *  before the tabs. */
  bottomPrefixActions?: ReactNode;
  /** Custom React node rendered immediately after the tabs (between tabs and
   *  the right-corner actions). Good place for a "+ new terminal" button. */
  bottomLeftActions?: ReactNode;
  /** Custom React node rendered at the far right of the bottom group's header. */
  bottomRightActions?: ReactNode;
  initialLeftWidth?: number;
  /** Where the left width is remembered: each thing the sidebar shows keeps
   *  its own (`dockview.left_width` when absent). */
  leftWidthMode?: LeftWidthMode;
  initialRightWidth?: number;
  initialBottomHeight?: number;
};

/** Panels with one renderer each (host id = component id). */
const STATIC_PANEL_IDS = [PANEL_LEFT, PANEL_CENTER, PANEL_TOP];
/** Renderers shared by many panels (host id from the panel's `hostId` param). */
const DYNAMIC_PANEL_IDS = ['bottom-tab', TOOL_PANEL_COMPONENT];

/**
 * Workspace layout backed by dockview-react.
 *
 * Layout:
 *   ┌───────┬──────────┬───────────┐
 *   │ left  │  center  │ workbench │   <- headers hidden for left/center;
 *   │       ├──────────┤ (tool     │      the workbench's tool tabs are
 *   │       │  bottom  │  tabs)    │      ordinary dockview tabs
 *   │       │  (tabs)  │           │
 *   └───────┴──────────┴───────────┘
 *
 * Each panel's React subtree is rendered into its dockview-managed DOM host
 * via createPortal, which preserves the parent React tree's context and state
 * across activations and tab reorders.
 */
export function DockviewLayout({
  workbench,
  left,
  center,
  top,
  topHeight = 48,
  bottomTabs,
  activeBottomTab,
  onActiveBottomTabChange,
  onBottomTabClose,
  onBottomTabsReorder,
  bottomPaneOpen = true,
  leftPaneOpen = true,
  bottomPrefixActions,
  bottomLeftActions,
  bottomRightActions,
  initialLeftWidth = 240,
  leftWidthMode,
  initialRightWidth = 400,
  initialBottomHeight = 280,
}: DockviewLayoutProps) {
  const { resolvedTheme } = useTheme();
  const { hosts, visible, components, tabComponents } = usePanelHosts(
    STATIC_PANEL_IDS,
    DYNAMIC_PANEL_IDS,
  );
  const apiRef = useRef<DockviewApi | null>(null);

  const refs = useLayoutPropRefs({
    bottomTabs,
    activeBottomTab,
    onActiveBottomTabChange,
    onBottomTabClose,
    onBottomTabsReorder,
    leftPaneOpen,
    bottomPrefixActions,
    bottomLeftActions,
    bottomRightActions,
    initialLeftWidth,
    initialRightWidth,
    initialBottomHeight,
  });

  const leftWidthKeyRef = useLeftWidthMode(
    apiRef,
    leftWidthMode ?? { storageKey: STORAGE_KEY_LEFT_WIDTH, defaultWidth: initialLeftWidth },
  );

  const ops = useLayoutPanelOps(refs);
  const onReady = useLayoutReady({
    apiRef,
    refs,
    ops,
    top,
    topHeight,
    bottomPaneOpen,
    leftWidthKeyRef,
  });

  const workbenchRef = useRef(workbench);
  useLayoutEffect(() => {
    workbenchRef.current = workbench;
  }, [workbench]);
  const workbenchTools = workbench?.tools.join(',') ?? '';
  // The desktop layout owns the workbench tools while it is mounted.
  useEffect(() => {
    if (!workbenchTools) return;
    // SAFETY: the ids were joined from `workbench.tools`, a ToolId list.
    return enableWorkbench(workbenchTools.split(',') as ToolId[]);
  }, [workbenchTools]);
  const workbenchDockRef = useRef<WorkbenchDock | null>(null);
  const detachWorkbenchRef = useRef<(() => void) | null>(null);
  const attachWorkbench = useCallback(() => {
    detachWorkbenchRef.current?.();
    detachWorkbenchRef.current = workbenchDockRef.current
      ? attachWorkbenchDock(workbenchDockRef.current)
      : null;
  }, []);
  const handleReady = useCallback(
    (event: DockviewReadyEvent) => {
      onReady(event);
      if (!workbenchRef.current) return;
      workbenchDockRef.current = createDockviewWorkbenchDock(event.api, {
        title: (toolId) => workbenchRef.current?.title(toolId) ?? toolId,
        newTabTitle: () => workbenchRef.current?.newTabTitle ?? 'New tab',
        rightWidth: () => readStoredSize(STORAGE_KEY_RIGHT_WIDTH) ?? initialRightWidth,
      });
      attachWorkbench();
    },
    [attachWorkbench, initialRightWidth, onReady],
  );
  // Dockview keeps its instance across an effect cleanup that is not an unmount
  // (StrictMode, a hidden `<Activity>`) and does not call `onReady` again: the
  // dock let go of in the cleanup is attached again here.
  useEffect(() => {
    if (!detachWorkbenchRef.current) attachWorkbench();
    return () => {
      detachWorkbenchRef.current?.();
      detachWorkbenchRef.current = null;
    };
  }, [attachWorkbench]);
  const openToolPanelIds = useWorkbenchStore((s) => s.openPanelIds);

  useLeftPaneSync(apiRef, leftPaneOpen);
  useKeepDockWidthsOnGridResize(apiRef);
  useKeepScrollPositions(apiRef);

  useLayoutBottomPaneSync({ apiRef, refs, ops, bottomTabs, activeBottomTab, bottomPaneOpen });

  const theme = dockviewThemeFor(resolvedTheme);

  return (
    <>
      <BottomHeaderActionsProvider value={refs.bottomHeaderActions}>
        <DockviewReact
          components={components}
          tabComponents={tabComponents}
          defaultTabComponent={WorkbenchToolTab}
          prefixHeaderActionsComponent={PrefixHeaderActions}
          leftHeaderActionsComponent={LeftHeaderActions}
          rightHeaderActionsComponent={RightHeaderActions}
          onReady={handleReady}
          theme={theme}
          singleTabMode="default"
          disableTabsOverflowList
          // A floating dock (`popout-dock.ts`) cannot be dragged off the layout.
          floatingGroupBounds="boundedWithinViewport"
          className="h-full w-full"
        />
      </BottomHeaderActionsProvider>
      {hosts[PANEL_LEFT] && createPortal(left, hosts[PANEL_LEFT])}
      {hosts[PANEL_CENTER] && createPortal(center, hosts[PANEL_CENTER])}
      {top !== undefined && hosts[PANEL_TOP] && createPortal(top, hosts[PANEL_TOP])}
      {workbench &&
        openToolPanelIds.map((panelId) => {
          const tool = toolOfPanelId(panelId);
          const host = hosts[panelId];
          const launcher = isLauncherPanelId(panelId);
          if ((!tool && !launcher) || !host) return null;
          const shown = visible[panelId] ?? true;
          return createPortal(
            <div
              className="h-full w-full"
              hidden={!shown}
              aria-hidden={!shown}
              data-testid={tool ? `workbench-tool-${tool.toolId}` : 'workbench-launcher'}
            >
              <PortalContainerScope host={host}>
                <DockPanelVisibleContext.Provider value={shown}>
                  {tool
                    ? workbench.render(tool.toolId, tool.instanceId)
                    : workbench.renderLauncher(panelId)}
                </DockPanelVisibleContext.Provider>
              </PortalContainerScope>
            </div>,
            host,
            panelId,
          );
        })}
      {bottomTabs?.map((tab) => {
        const host = hosts[bottomPanelId(tab.id)];
        return host ? createPortal(tab.content, host, `bottom:${tab.id}`) : null;
      })}
    </>
  );
}
