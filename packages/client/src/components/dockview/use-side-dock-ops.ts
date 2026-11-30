import type { DockviewApi } from 'dockview-react';
import { type MutableRefObject, useCallback } from 'react';

import { rememberDockPlacements, rememberedDockPosition } from './dock-placement';
import {
  DEFAULT_DESKTOP_WIDTH,
  PANEL_BROWSER,
  PANEL_CENTER,
  PANEL_DESKTOP,
  STORAGE_KEY_BROWSER_WIDTH,
  STORAGE_KEY_DESKTOP_WIDTH,
} from './layout-ids';
import { readStoredSize } from './layout-storage';
import type { LayoutPropRefs } from './use-layout-prop-refs';

/** Close a side dock's panel, marked as closed by us so its owner is not told. */
function closeSideDock(api: DockviewApi, panelId: string, suppressed: Set<string>): void {
  const panel = api.getPanel(panelId);
  if (!panel) return;
  rememberDockPlacements(api, [panelId]);
  suppressed.add(panelId);
  panel.api.close();
}

/**
 * Add / remove operations of DockviewLayout's side docks: the browser and the
 * Desktop, each one panel with its own tab.
 *
 * Both are added with `direction: 'right', referencePanel: 'center'`, which
 * splits center's column horizontally; since the right group was added with an
 * ABSOLUTE 'right' direction (root level), a side dock slots between the
 * center column and the right group: [left | center | dock | right]. A dock
 * the user moved into another group goes back there (`dock-placement.ts`).
 */
export function useSideDockOps(
  refs: Pick<LayoutPropRefs, 'browserTitleRef' | 'desktopTitleRef' | 'initialBrowserWidthRef'>,
  suppressCloseRef: MutableRefObject<Set<string>>,
) {
  const { browserTitleRef, desktopTitleRef, initialBrowserWidthRef } = refs;

  const addBrowserPanel = useCallback(
    (api: DockviewApi) =>
      api.addPanel({
        id: PANEL_BROWSER,
        component: PANEL_BROWSER,
        title: browserTitleRef.current,
        position: rememberedDockPosition(api, PANEL_BROWSER) ?? {
          direction: 'right',
          referencePanel: PANEL_CENTER,
        },
        // Read the stored width, not the mount-time ref: the browser opens per
        // thread, so it is closed and re-added on every thread switch and must
        // come back at the width the user last dragged it to.
        initialWidth: readStoredSize(STORAGE_KEY_BROWSER_WIDTH) ?? initialBrowserWidthRef.current,
      }),
    [browserTitleRef, initialBrowserWidthRef],
  );

  const removeBrowserPanel = useCallback(
    (api: DockviewApi) => closeSideDock(api, PANEL_BROWSER, suppressCloseRef.current),
    [suppressCloseRef],
  );

  const addDesktopPanel = useCallback(
    (api: DockviewApi) =>
      api.addPanel({
        id: PANEL_DESKTOP,
        component: PANEL_DESKTOP,
        title: desktopTitleRef.current,
        position: rememberedDockPosition(api, PANEL_DESKTOP) ?? {
          direction: 'right',
          referencePanel: PANEL_CENTER,
        },
        initialWidth: readStoredSize(STORAGE_KEY_DESKTOP_WIDTH) ?? DEFAULT_DESKTOP_WIDTH,
      }),
    [desktopTitleRef],
  );

  const removeDesktopPanel = useCallback(
    (api: DockviewApi) => closeSideDock(api, PANEL_DESKTOP, suppressCloseRef.current),
    [suppressCloseRef],
  );

  return { addBrowserPanel, removeBrowserPanel, addDesktopPanel, removeDesktopPanel };
}
