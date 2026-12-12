import type { DockviewApi, IDockviewPanel } from 'dockview-react';
import { useCallback, useRef } from 'react';

import { isRightPanelId } from '@/lib/dockview-right-panels';

import { rememberedDockPosition } from './dock-placement';
import {
  PANEL_CENTER,
  STORAGE_KEY_BOTTOM_HEIGHT,
  STORAGE_KEY_RIGHT_WIDTH,
  bottomPanelId,
  isBottomPanelId,
} from './layout-ids';
import { readStoredSize } from './layout-storage';
import type { BottomTabSpec } from './types';
import type { LayoutPropRefs } from './use-layout-prop-refs';

/** Whether a panel shares a group with a right workbench tab (a terminal opened as a tab). */
export function inWorkbenchGroup(panel: IDockviewPanel): boolean {
  return panel.params?.workbench === true || panel.group.panels.some((p) => isRightPanelId(p.id));
}

/**
 * A terminal opened from the workbench's launcher (openspec
 * `unified-tool-workbench`): the same `bottom:` panel and session as any
 * terminal, placed as a tab of the right workbench (or as its first group).
 * Dragged anywhere afterwards, it keeps its session.
 */
function addWorkbenchTerminal(api: DockviewApi, tab: BottomTabSpec, rightWidth: number) {
  const anchor = api.panels.find((p) => isRightPanelId(p.id) || p.params?.workbench === true);
  api.addPanel({
    id: bottomPanelId(tab.id),
    component: 'bottom-tab',
    title: tab.title,
    params: { hostId: bottomPanelId(tab.id), workbench: true },
    position: anchor ? { direction: 'within', referencePanel: anchor.id } : { direction: 'right' },
    initialWidth: anchor ? undefined : (readStoredSize(STORAGE_KEY_RIGHT_WIDTH) ?? rightWidth),
    renderer: 'always',
  });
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

/** Close bottom panels no longer in `desiredIds` (only right-workbench ones when bottom is hidden). */
function closeRemovedTerminals(
  api: DockviewApi,
  existingIds: Set<string>,
  desiredIds: Set<string>,
  includeBottom: boolean,
  suppress: Set<string>,
): void {
  const candidates = includeBottom
    ? existingIds
    : new Set(
        [...existingIds].filter((id) => {
          const panel = api.getPanel(id);
          return !!panel && inWorkbenchGroup(panel);
        }),
      );
  closeBottomPanelsNotIn(api, candidates, desiredIds, suppress);
}

/** Activate the requested terminal tab when it is mounted in a visible area. */
function activateBottomTab(
  api: DockviewApi,
  wantedActive: string | undefined,
  includeBottom: boolean,
): void {
  if (!wantedActive) return;
  const target = api.getPanel(bottomPanelId(wantedActive));
  if (target && (includeBottom || inWorkbenchGroup(target)) && !target.api.isActive) {
    target.api.setActive();
  }
}

/** Imperative add/remove/resize operations on DockviewLayout's bottom panels
 *  (the right workbench's tabs go through the workbench controller). */
export function useLayoutPanelOps(refs: LayoutPropRefs) {
  const { initialBottomHeightRef, initialRightWidthRef, bottomTabsRef, activeBottomTabRef } = refs;

  // ── Helpers ──
  const hideHeader = useCallback((panel: IDockviewPanel) => {
    panel.group.header.hidden = true;
  }, []);

  /** Panel ids that we're closing programmatically — used to suppress the
   *  owner's close callback (`onBottomTabClose`) so the
   *  store doesn't bounce. */
  const suppressCloseRef = useRef<Set<string>>(new Set());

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
   *  incremental add/remove so existing tabs (and their xterm state) survive.
   *  When `includeBottom` is false (bottom area hidden), only right-workbench
   *  terminals are added/closed so the bottom area stays untouched. */
  const syncBottomPanels = useCallback(
    (api: DockviewApi, includeBottom = true) => {
      const desired = bottomTabsRef.current ?? [];
      const existingIds = bottomPanelIds(api);
      const desiredIds = new Set(desired.map((t) => bottomPanelId(t.id)));

      // Add the panels that are wanted but missing BEFORE closing the stale
      // ones (another project's terminals): they join the group the stale ones
      // are in, so the terminal group keeps the place the user gave it.
      for (const tab of desired) {
        const id = bottomPanelId(tab.id);
        if (!existingIds.has(id) && tab.placement === 'right') {
          addWorkbenchTerminal(api, tab, initialRightWidthRef.current);
        } else if (includeBottom && !existingIds.has(id)) {
          const anchor = api.panels.find(
            (p) => isBottomPanelId(p.id) && p.id !== id && !inWorkbenchGroup(p),
          );
          if (anchor) {
            addBottomTabToGroup(api, tab, anchor.id);
          } else {
            addInitialBottomPanel(api, tab);
          }
        }
      }
      closeRemovedTerminals(api, existingIds, desiredIds, includeBottom, suppressCloseRef.current);
      activateBottomTab(api, activeBottomTabRef.current, includeBottom);
    },
    [
      activeBottomTabRef,
      addBottomTabToGroup,
      addInitialBottomPanel,
      bottomTabsRef,
      initialRightWidthRef,
    ],
  );

  return {
    hideHeader,
    suppressCloseRef,
    syncBottomPanels,
  };
}

export type LayoutPanelOps = ReturnType<typeof useLayoutPanelOps>;
