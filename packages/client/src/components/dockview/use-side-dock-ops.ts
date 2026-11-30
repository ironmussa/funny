import type { DockviewApi } from 'dockview-react';
import { type MutableRefObject, useCallback } from 'react';

import { rememberedDockPosition } from './dock-placement';
import { hideDock, showDock } from './dock-visibility';
import {
  DEFAULT_SIDE_DOCK_WIDTH,
  PANEL_BROWSER,
  PANEL_CENTER,
  STORAGE_KEY_BROWSER_WIDTH,
  type SideDockId,
  sideDockWidthKey,
} from './layout-ids';
import { readStoredSize } from './layout-storage';
import type { LayoutPropRefs } from './use-layout-prop-refs';

const isBrowserPanel = (id: string) => id === PANEL_BROWSER;

/**
 * Show / hide operations of DockviewLayout's side docks: the browser and the
 * `sideDocks` (Desktop, Files, Factory lanes), each one panel with its own tab. Hiding keeps
 * the panel where the user put it (`dock-visibility.ts`); the first open adds it.
 *
 * Each is added with `direction: 'right', referencePanel: 'center'`, which
 * splits center's column horizontally; since the right group was added with an
 * ABSOLUTE 'right' direction (root level), a side dock slots between the
 * center column and the right group: [left | center | dock | right]. A dock
 * the user moved into another group goes back there (`dock-placement.ts`).
 */
export function useSideDockOps(
  refs: Pick<LayoutPropRefs, 'browserTitleRef' | 'sideDocksRef' | 'initialBrowserWidthRef'>,
  suppressCloseRef: MutableRefObject<Set<string>>,
) {
  const { browserTitleRef, sideDocksRef, initialBrowserWidthRef } = refs;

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

  const setBrowserDock = useCallback(
    (api: DockviewApi, open: boolean) => {
      if (!open) hideDock(api, isBrowserPanel, suppressCloseRef.current);
      else if (!showDock(api, isBrowserPanel)) addBrowserPanel(api);
    },
    [addBrowserPanel, suppressCloseRef],
  );

  const addSidePanel = useCallback(
    (api: DockviewApi, id: SideDockId) =>
      api.addPanel({
        id,
        component: id,
        title: sideDocksRef.current?.find((dock) => dock.id === id)?.title ?? id,
        position: rememberedDockPosition(api, id) ?? {
          direction: 'right',
          referencePanel: PANEL_CENTER,
        },
        initialWidth: readStoredSize(sideDockWidthKey(id)) ?? DEFAULT_SIDE_DOCK_WIDTH[id],
      }),
    [sideDocksRef],
  );

  const setSideDock = useCallback(
    (api: DockviewApi, id: SideDockId, open: boolean) => {
      const isPanel = (panelId: string) => panelId === id;
      if (!open) hideDock(api, isPanel, suppressCloseRef.current);
      else if (!showDock(api, isPanel)) addSidePanel(api, id);
    },
    [addSidePanel, suppressCloseRef],
  );

  return { setBrowserDock, setSideDock };
}
