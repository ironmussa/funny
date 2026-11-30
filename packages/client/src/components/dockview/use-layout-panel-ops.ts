import type { DockviewApi, IDockviewPanel } from 'dockview-react';
import { type ReactNode, useCallback, useRef } from 'react';

import { PANEL_RIGHT, closeRightPanels, isRightPanelId } from '@/lib/dockview-right-panels';

import { rememberDockPlacements, rememberedDockPosition } from './dock-placement';
import {
  PANEL_CENTER,
  STORAGE_KEY_BOTTOM_HEIGHT,
  STORAGE_KEY_RIGHT_WIDTH,
  bottomPanelId,
  isBottomPanelId,
  rightPanelId,
} from './layout-ids';
import { readStoredSize, writeStoredSize } from './layout-storage';
import type { BottomTabSpec, RightTabSpec } from './types';
import type { LayoutPropRefs } from './use-layout-prop-refs';
import { useSideDockOps } from './use-side-dock-ops';

/** Runs `fn` with `flag` set, so the activations it causes are not reported as user choices. */
function whileSyncing(flag: { current: boolean }, fn: () => void): void {
  flag.current = true;
  try {
    fn();
  } finally {
    flag.current = false;
  }
}

/** The ids of the bottom group's panels. */
function bottomPanelIds(api: DockviewApi): Set<string> {
  return new Set(api.panels.filter((p) => isBottomPanelId(p.id)).map((p) => p.id));
}

/** Whether a terminal panel sits in a group that also holds another dock's panels. */
function sharesGroupWithOtherDocks(panel: IDockviewPanel): boolean {
  return panel.group.panels.some((p) => !isBottomPanelId(p.id));
}

/**
 * Close the bottom panels that are no longer wanted, marking each as closed by
 * us so the close does not bounce back to the store.
 */
function closeBottomPanelsNotIn(
  api: DockviewApi,
  existingIds: Set<string>,
  wantedIds: Set<string>,
  suppressed: Set<string>,
): void {
  for (const id of existingIds) {
    if (wantedIds.has(id)) continue;
    suppressed.add(id);
    api.getPanel(id)?.api.close();
  }
}

/**
 * Add the right group's tabs: the first one creates the group, the others join
 * it, and the stored active tab (or the first) is shown.
 */
function addRightTabPanels(
  api: DockviewApi,
  tabs: RightTabSpec[],
  width: number,
  activeTabId: string | undefined,
): void {
  const firstId = rightPanelId(tabs[0].id);
  tabs.forEach((tab, index) => {
    const first = index === 0;
    api.addPanel({
      id: rightPanelId(tab.id),
      component: 'right-tab',
      tabComponent: 'right-tab',
      title: tab.title,
      params: { hostId: rightPanelId(tab.id) },
      // The first tab takes an ABSOLUTE 'right': it lands at the root grid
      // edge, so the right group spans full height, even next to the bottom
      // (terminals) group below center.
      // A tab the user moved into another group goes back there.
      position:
        rememberedDockPosition(api, rightPanelId(tab.id)) ??
        (first ? { direction: 'right' } : { direction: 'within', referencePanel: firstId }),
      initialWidth: first ? width : undefined,
      renderer: 'always',
    });
  });
  api.getPanel(rightPanelId(activeTabId ?? tabs[0].id))?.api.setActive();
}

/** Imperative add/remove/resize operations on DockviewLayout's right, browser
 *  and bottom panels. */
export function useLayoutPanelOps(refs: LayoutPropRefs, right: ReactNode | undefined) {
  const {
    initialRightWidthRef,
    initialBottomHeightRef,
    rightTabsRef,
    activeRightTabRef,
    bottomTabsRef,
    activeBottomTabRef,
  } = refs;

  // ── Helpers ──
  const hideHeader = useCallback((panel: IDockviewPanel) => {
    panel.group.header.hidden = true;
  }, []);

  // ── Animation state ──
  /** True while a panel toggle animation is running. While true, the
   *  `onDidLayoutChange` persistence write is skipped so intermediate-frame
   *  sizes don't clobber the user's real width in localStorage. */
  const isAnimatingRef = useRef(false);

  // (Previously here: `pinLeftWidth` + `leftPinnedWidthRef`. They captured the
  // left sidebar's width at animation start and restored it on end to undo
  // `Sizing.Distribute` redistribution from `panel.api.close()`. Now that the
  // sidebar lives in an edge group with `LayoutPriority.Low`, the splitview
  // never takes from it in the first place — and calling `setSize` on the
  // panel side actually triggered a spurious shell-level resize that MOVED
  // the sidebar on every toggle. Removed.)

  /** True while the right panels are added or removed programmatically.
   *  Dockview activates each panel it adds, and a neighbour of each active
   *  panel it closes; those activations are not the user's choice and must not
   *  be reported as a tab change (they overwrote the stored review sub-tab, so
   *  closing and reopening the review pane lost the selected tab). */
  const syncingRightRef = useRef(false);

  // ── Right-pane management ──
  const addRightPanels = useCallback(
    (api: DockviewApi, widthOverride?: number) => {
      whileSyncing(syncingRightRef, () => {
        const desiredWidth =
          widthOverride ?? readStoredSize(STORAGE_KEY_RIGHT_WIDTH) ?? initialRightWidthRef.current;
        const tabs = rightTabsRef.current;
        if (tabs && tabs.length > 0) {
          addRightTabPanels(api, tabs, desiredWidth, activeRightTabRef.current);
        } else if (right !== undefined) {
          const panel = api.addPanel({
            id: PANEL_RIGHT,
            component: PANEL_RIGHT,
            title: 'Review',
            position: { direction: 'right' },
            initialWidth: desiredWidth,
          });
          hideHeader(panel);
        }
      });
    },
    [activeRightTabRef, hideHeader, initialRightWidthRef, right, rightTabsRef],
  );

  const removeRightPanels = useCallback(
    (api: DockviewApi) =>
      whileSyncing(syncingRightRef, () => {
        rememberDockPlacements(
          api,
          api.panels.filter((p) => isRightPanelId(p.id)).map((p) => p.id),
        );
        closeRightPanels(api);
      }),
    [],
  );

  /** Panel ids that we're closing programmatically — used to suppress the
   *  `onBottomTabClose` callback so the store doesn't bounce. */
  const suppressCloseRef = useRef<Set<string>>(new Set());

  // The browser and Desktop docks: one panel each, beside the center.
  const sideDocks = useSideDockOps(refs, suppressCloseRef);

  // ── Bottom-pane management ──
  /** Add the FIRST bottom panel (creates the group below center). */
  const addInitialBottomPanel = useCallback(
    (api: DockviewApi, tab: BottomTabSpec, heightOverride?: number) => {
      return api.addPanel({
        id: bottomPanelId(tab.id),
        component: 'bottom-tab',
        title: tab.title,
        params: { hostId: bottomPanelId(tab.id) },
        position: { direction: 'below', referencePanel: PANEL_CENTER },
        // Stored height, not the mount-time ref: the bottom group is removed
        // when the terminal scope has no tabs and re-added on the way back.
        initialHeight:
          heightOverride ??
          readStoredSize(STORAGE_KEY_BOTTOM_HEIGHT) ??
          initialBottomHeightRef.current,
        renderer: 'always',
      });
    },
    [initialBottomHeightRef],
  );

  /** Add a subsequent bottom panel to the existing bottom group. */
  const addBottomTabToGroup = useCallback(
    (api: DockviewApi, tab: BottomTabSpec, anchorId: string) => {
      return api.addPanel({
        id: bottomPanelId(tab.id),
        component: 'bottom-tab',
        title: tab.title,
        params: { hostId: bottomPanelId(tab.id) },
        position: { direction: 'within', referencePanel: anchorId },
        renderer: 'always',
      });
    },
    [],
  );

  const getCurrentBottomHeight = useCallback((api: DockviewApi): number | null => {
    const p = api.panels.find((panel) => isBottomPanelId(panel.id));
    if (!p) return null;
    const h = p.group.height;
    return Number.isFinite(h) && h > 0 ? h : null;
  }, []);

  const collapseBottomPane = useCallback(
    (api: DockviewApi) => {
      const p = api.panels.find((panel) => isBottomPanelId(panel.id));
      // A terminal the user docked into another group: that group is not ours to size.
      if (!p || sharesGroupWithOtherDocks(p)) return;
      const currentHeight = getCurrentBottomHeight(api);
      if (currentHeight) writeStoredSize(STORAGE_KEY_BOTTOM_HEIGHT, currentHeight);
      p.group.api.setConstraints({
        minimumHeight: 0,
        maximumHeight: Number.MAX_SAFE_INTEGER,
      });
      p.api.setSize({ height: 0 });
    },
    [getCurrentBottomHeight],
  );

  const expandBottomPane = useCallback(
    (api: DockviewApi) => {
      const p = api.panels.find((panel) => isBottomPanelId(panel.id));
      if (!p || sharesGroupWithOtherDocks(p)) return;
      const nextHeight =
        readStoredSize(STORAGE_KEY_BOTTOM_HEIGHT) ?? initialBottomHeightRef.current;
      p.group.api.setConstraints({
        minimumHeight: 100,
        maximumHeight: Number.MAX_SAFE_INTEGER,
      });
      p.api.setSize({ height: nextHeight });
    },
    [initialBottomHeightRef],
  );

  /** Sync dockview's bottom panels to match `bottomTabs` exactly, doing
   *  incremental add/remove so existing tabs (and their xterm state) survive. */
  const syncBottomPanels = useCallback(
    (api: DockviewApi) => {
      const desired = bottomTabsRef.current ?? [];
      const existingIds = bottomPanelIds(api);
      const desiredIds = new Set(desired.map((t) => bottomPanelId(t.id)));

      // Add the panels that are wanted but missing BEFORE closing the stale
      // ones (another project's terminals): they join the group the stale ones
      // are in, so the terminal group keeps the place the user gave it.
      for (const tab of desired) {
        const id = bottomPanelId(tab.id);
        if (!existingIds.has(id)) {
          const anchor = api.panels.find((p) => isBottomPanelId(p.id) && p.id !== id);
          if (anchor) {
            addBottomTabToGroup(api, tab, anchor.id);
          } else {
            addInitialBottomPanel(api, tab);
          }
        }
      }
      closeBottomPanelsNotIn(api, existingIds, desiredIds, suppressCloseRef.current);

      // Activate the requested tab.
      const wantedActive = activeBottomTabRef.current;
      if (wantedActive) {
        const target = api.getPanel(bottomPanelId(wantedActive));
        if (target && !target.api.isActive) target.api.setActive();
      }
    },
    [activeBottomTabRef, addBottomTabToGroup, addInitialBottomPanel, bottomTabsRef],
  );

  return {
    hideHeader,
    isAnimatingRef,
    suppressCloseRef,
    syncingRightRef,
    addRightPanels,
    removeRightPanels,
    ...sideDocks,
    collapseBottomPane,
    expandBottomPane,
    syncBottomPanels,
  };
}

export type LayoutPanelOps = ReturnType<typeof useLayoutPanelOps>;
