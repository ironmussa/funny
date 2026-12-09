import type { DockviewApi, DockviewGroupPanel } from 'dockview-react';

import { rememberDockPlacements } from './dock-placement';

/**
 * The one rule for opening and closing a dock (review, files, browser,
 * Desktop, terminal): funny shows or hides it, and never takes it out of the
 * layout. A hidden group keeps its place in dockview's grid, so a dock the
 * user put below another one, or beside it, comes back exactly there. Only
 * the user removes a dock's panel (the X on its tab).
 *
 * `isDockPanel` names the panels of one dock.
 */
type IsDockPanel = (panelId: string) => boolean;

function dockGroups(api: DockviewApi, isDockPanel: IsDockPanel): DockviewGroupPanel[] {
  const groups = new Set<DockviewGroupPanel>();
  for (const panel of api.panels) if (isDockPanel(panel.id)) groups.add(panel.group);
  return [...groups];
}

/**
 * Hide a dock. A group holding only its panels is hidden. A panel the user
 * dropped into another dock's group is closed instead (hiding that group
 * would hide the other dock too); it is re-added beside its former group
 * mates (`dock-placement.ts`). `suppressed` marks the closes as ours, so the
 * dock's owner is not told the user closed it.
 */
export function hideDock(api: DockviewApi, isDockPanel: IsDockPanel, suppressed: Set<string>) {
  const closing: string[] = [];
  for (const group of dockGroups(api, isDockPanel)) {
    // A dock in its own window (or floating) has no place in the grid to keep:
    // closing its panel closes that window, and the dock reopens in the grid.
    if (group.api.location.type !== 'grid') {
      closing.push(...group.panels.filter((p) => isDockPanel(p.id)).map((p) => p.id));
    } else if (group.panels.every((p) => isDockPanel(p.id))) {
      if (group.api.isVisible) group.api.setVisible(false);
    } else {
      closing.push(...group.panels.filter((p) => isDockPanel(p.id)).map((p) => p.id));
    }
  }
  rememberDockPlacements(api, closing);
  for (const id of closing) {
    suppressed.add(id);
    api.getPanel(id)?.api.close();
  }
}

/**
 * Show a dock hidden by {@link hideDock}. Returns false when the dock has no
 * panel in the layout (never opened, or closed by the user): the caller adds it.
 */
export function showDock(api: DockviewApi, isDockPanel: IsDockPanel): boolean {
  const groups = dockGroups(api, isDockPanel);
  for (const group of groups) if (!group.api.isVisible) group.api.setVisible(true);
  return groups.length > 0;
}
