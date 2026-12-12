import type { DockviewApi } from 'dockview-react';
import { type MutableRefObject, useCallback } from 'react';

import { rememberedDockPosition } from './dock-placement';
import { hideDock, showDock } from './dock-visibility';
import { PANEL_BROWSER, PANEL_CENTER, STORAGE_KEY_BROWSER_WIDTH } from './layout-ids';
import { readStoredSize } from './layout-storage';
import type { LayoutPropRefs } from './use-layout-prop-refs';

const isBrowserPanel = (id: string) => id === PANEL_BROWSER;

/**
 * Show / hide operations of DockviewLayout's browser dock (until the browser
 * is a workbench tool, openspec `unified-tool-workbench` task 5.1). Hiding
 * keeps the panel where the user put it (`dock-visibility.ts`); the first open
 * adds it, beside the center: [left | center | browser | workbench]. A browser
 * the user moved into another group goes back there (`dock-placement.ts`).
 */
export function useSideDockOps(
  refs: Pick<LayoutPropRefs, 'browserTitleRef' | 'initialBrowserWidthRef'>,
  suppressCloseRef: MutableRefObject<Set<string>>,
) {
  const { browserTitleRef, initialBrowserWidthRef } = refs;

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

  return { setBrowserDock };
}
