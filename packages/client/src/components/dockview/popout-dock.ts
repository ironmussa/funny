import type { DockviewApi, IDockviewPanel } from 'dockview-react';

import { createClientLogger } from '@/lib/client-logger';
import { isRightPanelId } from '@/lib/dockview-right-panels';

import { rememberDockPlacements, rememberedDockMate } from './dock-placement';
import {
  PANEL_BROWSER,
  PANEL_CENTER,
  STORAGE_KEY_BROWSER_WIDTH,
  STORAGE_KEY_RIGHT_WIDTH,
} from './layout-ids';
import { readStoredSize } from './layout-storage';

const log = createClientLogger('dock-popout');

/** DockviewLayout's default `initialBrowserWidth`. */
const DEFAULT_BROWSER_WIDTH = 480;

/**
 * The page dockview opens a popout group in. It must exist as a real file
 * (`public/popout.html`): without it the server answers the SPA's
 * `index.html`, and a second copy of funny boots inside the popout window.
 */
export const POPOUT_URL = '/popout.html';

/** The docks that can leave the main window: the browser and every workbench tool tab. */
export const isPopoutDockId = (id: string) => id === PANEL_BROWSER || isRightPanelId(id);

/** DockviewLayout's default `initialRightWidth`. */
const DEFAULT_RIGHT_WIDTH = 400;

/** The width a dock gets back in the main window when it has no group to rejoin. */
function dockedWidth(panelId: string): number {
  if (isRightPanelId(panelId))
    return readStoredSize(STORAGE_KEY_RIGHT_WIDTH) ?? DEFAULT_RIGHT_WIDTH;
  return readStoredSize(STORAGE_KEY_BROWSER_WIDTH) ?? DEFAULT_BROWSER_WIDTH;
}

/**
 * The popout window is a bare page: dockview copies the stylesheets into it,
 * but not the classes and inline variables of the main `<html>` (the `dark`
 * theme class, the font-size variables), which every theme color reads.
 */
export function copyRootAppearance(from: Document, to: Document): void {
  to.documentElement.className = from.documentElement.className;
  const style = from.documentElement.getAttribute('style');
  if (style) to.documentElement.setAttribute('style', style);
  else to.documentElement.removeAttribute('style');
}

/** What {@link syncPopoutHeaders} reads and writes of a dockview group. */
interface PopoutHeaderGroup {
  readonly panels: readonly { readonly id: string }[];
  readonly api: { readonly location: { readonly type: string } };
  readonly header: { hidden: boolean };
}

/**
 * A dock in its own window shows no tab strip: the window is the dock, and
 * closing it brings the dock back to the layout (dockview moves the panels
 * back). Back in the layout, or floating, its group shows the strip again.
 * Only groups of docks alone are touched; run on every layout change.
 */
export function syncPopoutHeaders(api: { readonly groups: readonly PopoutHeaderGroup[] }): void {
  for (const group of api.groups) {
    if (group.panels.length === 0 || !group.panels.every((p) => isPopoutDockId(p.id))) continue;
    const hidden = group.api.location.type === 'popout';
    if (group.header.hidden !== hidden) group.header.hidden = hidden;
  }
}

/** Whether a dock panel is outside the main grid (in its own window or floating). */
function isPoppedOut(panel: IDockviewPanel): boolean {
  return panel.group.api.location.type !== 'grid';
}

/**
 * Moves a dock panel into its own OS window, at the size it has now. Where it
 * sat is remembered first, so {@link dockPanelBack} returns it there.
 */
export async function popOutDockPanel(api: DockviewApi, panelId: string): Promise<boolean> {
  const panel = api.getPanel(panelId);
  if (!panel || isPoppedOut(panel)) return false;
  rememberDockPlacements(api, [panelId]);
  let popout: Window | undefined;
  const opened = await api.addPopoutGroup(panel, {
    popoutUrl: POPOUT_URL,
    position: {
      width: Math.max(panel.api.width, 480),
      height: Math.max(panel.api.height, 480),
      left: window.screenX + 80,
      top: window.screenY + 80,
    },
    onDidOpen: (event) => {
      popout = event.window;
    },
  });
  if (opened && popout) {
    copyRootAppearance(document, popout.document);
    // The window's title names the dock, since its tab strip is hidden.
    popout.document.title = panel.title ?? panelId;
    syncPopoutHeaders(api);
  }
  // Dockview leaves the panel in the main window when the browser blocks the window.
  if (!opened) log.warn('dock popout window did not open', { panelId });
  return opened;
}

/**
 * Brings a popped-out dock panel back into the main window: as a tab beside
 * the panels it shared a group with, or, when none of them is open, in a new
 * group right of the center (the dock's default place). Dockview closes the
 * popout window once its group is empty.
 */
export function dockPanelBack(api: DockviewApi, panelId: string): void {
  const panel = api.getPanel(panelId);
  if (!panel || !isPoppedOut(panel)) return;
  const mate = rememberedDockMate(api, panelId, (mateId) => {
    const matePanel = api.getPanel(mateId);
    return !!matePanel && !isPoppedOut(matePanel);
  });
  const matePanel = mate && api.getPanel(mate.mateId);
  if (mate && matePanel) {
    panel.api.moveTo({ group: matePanel.group, index: mate.index });
    return;
  }
  panel.api.moveTo({
    group: api.addGroup({
      direction: 'right',
      referencePanel: PANEL_CENTER,
      initialWidth: dockedWidth(panelId),
    }),
  });
}

/**
 * Floats a dock panel above the layout, inside the page: a window with no
 * browser chrome (an OS popout always shows the browser's address bar). Where
 * it sat is remembered, so {@link dockPanelBack} returns it there.
 */
export function floatDockPanel(api: DockviewApi, panelId: string): void {
  const panel = api.getPanel(panelId);
  if (!panel || isPoppedOut(panel)) return;
  rememberDockPlacements(api, [panelId]);
  const width = Math.min(Math.max(panel.api.width, 480), api.width - 2 * FLOAT_MARGIN);
  const height = Math.min(Math.max(panel.api.height, 360), api.height - 2 * FLOAT_MARGIN);
  api.addFloatingGroup(panel, {
    width,
    height,
    x: Math.max(FLOAT_MARGIN, (api.width - width) / 2),
    y: Math.max(FLOAT_MARGIN, (api.height - height) / 2),
  });
}

/** The gap between a floating dock and the edge of the layout when it opens. */
const FLOAT_MARGIN = 40;
