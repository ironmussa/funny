import type { AddPanelPositionOptions, DockviewApi, IDockviewPanel } from 'dockview-react';
import { type ReactNode, useCallback, useRef } from 'react';

import { PANEL_RIGHT, isRightPanelId } from '@/lib/dockview-right-panels';

import { rememberedDockPosition } from './dock-placement';
import {
  PANEL_CENTER,
  STORAGE_KEY_BOTTOM_HEIGHT,
  STORAGE_KEY_RIGHT_WIDTH,
  bottomPanelId,
  isBottomPanelId,
  rightPanelId,
} from './layout-ids';
import { readStoredSize } from './layout-storage';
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

/** One panel of the right pane: a review tab, or the single header-less panel. */
type RightPanelSpec = { id: string; title: string; tab: boolean };

/** The right panels the props want: the review tabs, or the single panel. */
function wantedRightPanels(tabs: RightTabSpec[] | undefined, hasSingle: boolean): RightPanelSpec[] {
  if (tabs && tabs.length > 0) {
    return tabs.map((t) => ({ id: rightPanelId(t.id), title: t.title, tab: true }));
  }
  return hasSingle ? [{ id: PANEL_RIGHT, title: 'Review', tab: false }] : [];
}

function addRightPanel(
  api: DockviewApi,
  spec: RightPanelSpec,
  position: AddPanelPositionOptions,
  initialWidth?: number,
): void {
  if (spec.tab) {
    api.addPanel({
      id: spec.id,
      component: 'right-tab',
      tabComponent: 'right-tab',
      params: { hostId: spec.id },
      renderer: 'always',
      title: spec.title,
      position,
      initialWidth,
    });
  } else {
    api.addPanel({
      id: spec.id,
      component: PANEL_RIGHT,
      title: spec.title,
      position,
      initialWidth,
    });
  }
}

/** A group holding only the single right panel has no tab bar; any other shows it. */
function syncRightHeaders(api: DockviewApi): void {
  for (const panel of api.panels) {
    if (!isRightPanelId(panel.id)) continue;
    panel.group.header.hidden = panel.group.panels.every((p) => p.id === PANEL_RIGHT);
  }
}

/** Show the stored active review tab (or the first), or the single panel. */
function activateRightPanel(api: DockviewApi, specs: RightPanelSpec[], activeTabId?: string) {
  const wanted = activeTabId ? rightPanelId(activeTabId) : undefined;
  const target = specs.find((s) => s.id === wanted) ?? specs[0];
  if (target) api.getPanel(target.id)?.api.setActive();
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

  /** True while the right panels are added or removed programmatically.
   *  Dockview activates each panel it adds, and a neighbour of each active
   *  panel it closes; those activations are not the user's choice and must not
   *  be reported as a tab change (they overwrote the stored review sub-tab, so
   *  closing and reopening the review pane lost the selected tab). */
  const syncingRightRef = useRef(false);

  /** Panel ids that we're closing programmatically — used to suppress the
   *  owner's close callback (`onBottomTabClose`, `onBrowserClose`, …) so the
   *  store doesn't bounce. */
  const suppressCloseRef = useRef<Set<string>>(new Set());

  // ── Right-pane management ──
  /** Add the right pane when it has no panel: the first one at the root's
   *  right edge (full height, beside the terminals), the others as its tabs.
   *  A panel the user had moved into another dock's group goes back there. */
  const addRightPanels = useCallback(
    (api: DockviewApi) => {
      whileSyncing(syncingRightRef, () => {
        const specs = wantedRightPanels(rightTabsRef.current, right !== undefined);
        const width = readStoredSize(STORAGE_KEY_RIGHT_WIDTH) ?? initialRightWidthRef.current;
        specs.forEach((spec, index) => {
          const first = index === 0;
          addRightPanel(
            api,
            spec,
            rememberedDockPosition(api, spec.id) ??
              (first
                ? { direction: 'right' }
                : { direction: 'within', referencePanel: specs[0].id }),
            first ? width : undefined,
          );
        });
        syncRightHeaders(api);
        activateRightPanel(api, specs, activeRightTabRef.current);
      });
    },
    [activeRightTabRef, initialRightWidthRef, right, rightTabsRef],
  );

  /** Bring the right panels in line with the props one by one, in place: a
   *  new panel joins the group of one already there BEFORE the stale ones
   *  close, so the pane never leaves the place the user gave it. */
  const syncRightPanels = useCallback(
    (api: DockviewApi) => {
      const existing = api.panels.filter((p) => isRightPanelId(p.id)).map((p) => p.id);
      if (existing.length === 0) {
        addRightPanels(api);
        return;
      }
      const specs = wantedRightPanels(rightTabsRef.current, right !== undefined);
      const wanted = new Set(specs.map((spec) => spec.id));
      const missing = specs.filter((spec) => !existing.includes(spec.id));
      const stale = existing.filter((id) => !wanted.has(id));
      if (missing.length === 0 && stale.length === 0) return;
      whileSyncing(syncingRightRef, () => {
        const anchor = existing.find((id) => wanted.has(id)) ?? existing[0];
        for (const spec of missing) {
          addRightPanel(
            api,
            spec,
            rememberedDockPosition(api, spec.id) ?? {
              direction: 'within',
              referencePanel: anchor,
            },
          );
        }
        for (const id of stale) {
          suppressCloseRef.current.add(id);
          api.getPanel(id)?.api.close();
        }
        syncRightHeaders(api);
        if (missing.length > 0) activateRightPanel(api, specs, activeRightTabRef.current);
      });
    },
    [activeRightTabRef, addRightPanels, right, rightTabsRef],
  );

  // The browser and the side docks (Desktop, Files, Factory lanes): one panel each, beside the center.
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
        // A terminal the user had moved into another dock's group goes back there.
        position: rememberedDockPosition(api, bottomPanelId(tab.id)) ?? {
          direction: 'below',
          referencePanel: PANEL_CENTER,
        },
        // Stored height, not the mount-time ref: the group is added again after
        // the user closed every terminal tab.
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
    suppressCloseRef,
    syncingRightRef,
    addRightPanels,
    syncRightPanels,
    ...sideDocks,
    syncBottomPanels,
  };
}

export type LayoutPanelOps = ReturnType<typeof useLayoutPanelOps>;
