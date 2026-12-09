import { type DockviewApi, DockviewReact } from 'dockview-react';
import { useTheme } from 'next-themes';
import { type ReactNode, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';

import { PortalContainerScope } from '@/components/ui/portal-container';
import { PANEL_RIGHT } from '@/lib/dockview-right-panels';
import 'dockview-react/dist/styles/dockview.css';

import {
  BottomHeaderActionsProvider,
  LeftHeaderActions,
  PrefixHeaderActions,
  RightHeaderActions,
} from './dockview/BottomHeaderActions';
import {
  PANEL_BROWSER,
  PANEL_CENTER,
  PANEL_LEFT,
  PANEL_TOP,
  SIDE_DOCK_IDS,
  STORAGE_KEY_LEFT_WIDTH,
  bottomPanelId,
  rightPanelId,
} from './dockview/layout-ids';
import { DockPanelVisibleContext } from './dockview/panel-visibility';
import { dockviewThemeFor } from './dockview/theme';
import type { BottomTabSpec, RightTabSpec, SideDockSpec } from './dockview/types';
import { useKeepDockWidthsOnGridResize } from './dockview/use-keep-dock-widths';
import { useLayoutBottomPaneSync } from './dockview/use-layout-bottom-pane-sync';
import { useLayoutPanelOps } from './dockview/use-layout-panel-ops';
import { useLayoutPropRefs } from './dockview/use-layout-prop-refs';
import { useLayoutReady } from './dockview/use-layout-ready';
import { useLayoutRightPaneSync } from './dockview/use-layout-right-pane-sync';
import { useLeftPaneSync } from './dockview/use-left-pane-sync';
import { type LeftWidthMode, useLeftWidthMode } from './dockview/use-left-width-mode';
import { usePanelHosts } from './dockview/use-panel-hosts';

type DockviewLayoutProps = {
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
  /** Single right slot — only used when `rightTabs` is not provided. */
  right?: ReactNode;
  /** Multi-tab right group (fixed set, headers visible, no close on tabs). */
  rightTabs?: RightTabSpec[];
  activeRightTab?: string;
  onActiveRightTabChange?: (id: string) => void;
  rightPaneOpen?: boolean;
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
  /** Browser annotator panel — single panel docked between center and right. */
  browser?: ReactNode;
  browserOpen?: boolean;
  browserTitle?: string;
  /** Fires when the user clicks the browser panel's native X. */
  onBrowserClose?: () => void;
  /** The side docks (Desktop, Files, Factory lanes) — one panel each with its own tab, beside the center like the browser. */
  sideDocks?: readonly SideDockSpec[];
  initialLeftWidth?: number;
  /** Where the left width is remembered: each thing the sidebar shows keeps
   *  its own (`dockview.left_width` when absent). */
  leftWidthMode?: LeftWidthMode;
  initialRightWidth?: number;
  initialBottomHeight?: number;
  initialBrowserWidth?: number;
};

/** Panels with one renderer each (host id = component id). */
const STATIC_PANEL_IDS = [
  PANEL_LEFT,
  PANEL_CENTER,
  PANEL_RIGHT,
  PANEL_BROWSER,
  ...SIDE_DOCK_IDS,
  PANEL_TOP,
];
/** Renderers shared by many panels (host id from the panel's `hostId` param). */
const DYNAMIC_PANEL_IDS = ['right-tab', 'bottom-tab'];

/**
 * Workspace layout backed by dockview-react.
 *
 * Layout:
 *   ┌───────┬──────────┬───────┐
 *   │ left  │  center  │ right │   <- headers hidden for left/center,
 *   │       ├──────────┤  (tabs│      visible for right (tab group)
 *   │       │  bottom  │  if   │
 *   │       │  (tabs)  │ given)│
 *   └───────┴──────────┴───────┘
 *
 * Each panel's React subtree is rendered into its dockview-managed DOM host
 * via createPortal, which preserves the parent React tree's context and state
 * across activations and tab reorders.
 */
export function DockviewLayout({
  left,
  center,
  top,
  topHeight = 48,
  right,
  rightTabs,
  activeRightTab,
  onActiveRightTabChange,
  rightPaneOpen = true,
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
  browser,
  browserOpen = false,
  browserTitle = 'Browser',
  onBrowserClose,
  sideDocks,
  initialLeftWidth = 240,
  leftWidthMode,
  initialRightWidth = 400,
  initialBottomHeight = 280,
  initialBrowserWidth = 480,
}: DockviewLayoutProps) {
  const { resolvedTheme } = useTheme();
  const { hosts, visible, components, tabComponents } = usePanelHosts(
    STATIC_PANEL_IDS,
    DYNAMIC_PANEL_IDS,
  );
  const apiRef = useRef<DockviewApi | null>(null);

  const isTabbedRight = !!(rightTabs && rightTabs.length > 0);
  const refs = useLayoutPropRefs({
    rightTabs,
    activeRightTab,
    onActiveRightTabChange,
    bottomTabs,
    activeBottomTab,
    onActiveBottomTabChange,
    onBottomTabClose,
    onBottomTabsReorder,
    leftPaneOpen,
    bottomPrefixActions,
    bottomLeftActions,
    bottomRightActions,
    browserTitle,
    onBrowserClose,
    sideDocks,
    initialLeftWidth,
    initialRightWidth,
    initialBottomHeight,
    initialBrowserWidth,
  });

  const leftWidthKeyRef = useLeftWidthMode(
    apiRef,
    leftWidthMode ?? { storageKey: STORAGE_KEY_LEFT_WIDTH, defaultWidth: initialLeftWidth },
  );

  const ops = useLayoutPanelOps(refs, right);
  const { setBrowserDock, setSideDock } = ops;
  // The open side docks, as a stable array that changes only when one opens or closes.
  const openKey = (sideDocks ?? [])
    .filter((dock) => dock.open)
    .map((dock) => dock.id)
    .join(',');
  const openSideDocks = useMemo(
    () => SIDE_DOCK_IDS.filter((id) => openKey.split(',').includes(id)),
    [openKey],
  );

  const onReady = useLayoutReady({
    apiRef,
    refs,
    ops,
    top,
    topHeight,
    rightPaneOpen,
    browser,
    browserOpen,
    openSideDocks,
    bottomPaneOpen,
    leftWidthKeyRef,
  });

  useLeftPaneSync(apiRef, leftPaneOpen);
  useKeepDockWidthsOnGridResize(apiRef);

  // Show / hide the browser and the side docks when their open flag changes
  // (the first sync of a mounted layout is done by onReady).
  const showsBrowser = browserOpen && browser !== undefined;
  useEffect(() => {
    if (apiRef.current) setBrowserDock(apiRef.current, showsBrowser);
  }, [showsBrowser, setBrowserDock]);
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    for (const id of SIDE_DOCK_IDS) setSideDock(api, id, openSideDocks.includes(id));
  }, [openSideDocks, setSideDock]);

  useLayoutRightPaneSync({
    apiRef,
    ops,
    right,
    rightTabs,
    activeRightTab,
    isTabbedRight,
    rightPaneOpen,
  });

  useLayoutBottomPaneSync({ apiRef, refs, ops, bottomTabs, activeBottomTab, bottomPaneOpen });

  const theme = dockviewThemeFor(resolvedTheme);

  return (
    <>
      <BottomHeaderActionsProvider value={refs.bottomHeaderActions}>
        <DockviewReact
          components={components}
          tabComponents={tabComponents}
          prefixHeaderActionsComponent={PrefixHeaderActions}
          leftHeaderActionsComponent={LeftHeaderActions}
          rightHeaderActionsComponent={RightHeaderActions}
          onReady={onReady}
          theme={theme}
          singleTabMode="default"
          // A floating dock (`popout-dock.ts`) cannot be dragged off the layout.
          floatingGroupBounds="boundedWithinViewport"
          className="h-full w-full"
        />
      </BottomHeaderActionsProvider>
      {hosts[PANEL_LEFT] && createPortal(left, hosts[PANEL_LEFT])}
      {hosts[PANEL_CENTER] && createPortal(center, hosts[PANEL_CENTER])}
      {top !== undefined && hosts[PANEL_TOP] && createPortal(top, hosts[PANEL_TOP])}
      {!isTabbedRight &&
        right !== undefined &&
        hosts[PANEL_RIGHT] &&
        createPortal(right, hosts[PANEL_RIGHT])}
      {isTabbedRight &&
        rightTabs?.map((tab) => {
          const hostId = rightPanelId(tab.id);
          const host = hosts[hostId];
          // Every tab stays mounted (`renderer: 'always'`); only the ones shown
          // are visible, so a hidden tab cannot paint over or take focus. Each
          // group of a split right pane shows its own active tab, so the
          // panel's own visibility decides; the stored active tab is only the
          // fallback until dockview has reported it.
          const active = visible[hostId] ?? (activeRightTab ?? rightTabs[0]?.id) === tab.id;
          return host
            ? createPortal(
                <div
                  className="h-full w-full"
                  hidden={!active}
                  aria-hidden={!active}
                  data-review-tab-content={tab.id}
                  data-testid={`review-tab-content-${tab.id}`}
                >
                  <DockPanelVisibleContext.Provider value={active}>
                    {tab.content}
                  </DockPanelVisibleContext.Provider>
                </div>,
                host,
                tab.id,
              )
            : null;
        })}
      {bottomTabs?.map((tab) => {
        const host = hosts[bottomPanelId(tab.id)];
        return host ? createPortal(tab.content, host, `bottom:${tab.id}`) : null;
      })}
      {/* The browser and the side docks can move to their own window (popout-dock.ts). */}
      {browser !== undefined &&
        hosts[PANEL_BROWSER] &&
        createPortal(
          <PortalContainerScope host={hosts[PANEL_BROWSER]}>{browser}</PortalContainerScope>,
          hosts[PANEL_BROWSER],
        )}
      {sideDocks?.map((dock) => {
        const host = hosts[dock.id];
        return host
          ? createPortal(
              <PortalContainerScope host={host}>{dock.content}</PortalContainerScope>,
              host,
              `side:${dock.id}`,
            )
          : null;
      })}
    </>
  );
}
