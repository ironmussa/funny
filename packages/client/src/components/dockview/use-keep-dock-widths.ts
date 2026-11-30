import type { DockviewApi, DockviewGroupPanel } from 'dockview-react';
import { type MutableRefObject, useEffect } from 'react';

import { PANEL_CENTER, PANEL_LEFT, PANEL_TOP, isBottomPanelId } from './layout-ids';

/** A dock group beside the center column, with its edges on screen. */
export interface DockBox {
  id: string;
  left: number;
  right: number;
}

/**
 * Which docks to give back their width, in order, after the grid beside the
 * left sidebar changed width.
 *
 * Dockview's grid hands any space it gains or loses to its LAST column first.
 * So the docks are restored from left to right while the last column (the
 * right pane, at the window's edge) absorbs the difference; then setting the
 * center's width hands the last column exactly its old width back. When the
 * center is itself the last column, every dock is restored and the center
 * takes what is left.
 */
export function planDockRestore(centerRight: number, docks: readonly DockBox[]): string[] {
  const lastRight = Math.max(...docks.map((dock) => dock.right));
  const centerIsLast = centerRight >= lastRight;
  return [...docks]
    .sort((a, b) => a.left - b.left)
    .filter((dock) => centerIsLast || dock.right < lastRight)
    .map((dock) => dock.id);
}

const isCenterColumn = (group: DockviewGroupPanel) =>
  group.panels.some((panel) => panel.id === PANEL_CENTER || isBottomPanelId(panel.id));
const isEdge = (group: DockviewGroupPanel) =>
  group.panels.some((panel) => panel.id === PANEL_LEFT || panel.id === PANEL_TOP);

/**
 * Keeps the docks beside the center (the right pane, the browser, the side
 * docks) at their width when the left sidebar is resized, collapsed or
 * expanded: the center alone takes or gives the space.
 *
 * Dockview lays the grid out proportionally, so without this a drag of the
 * left sidebar's sash also moved the right pane's sash. The left group's
 * dimension event fires before the grid is laid out at its new width, so the
 * widths read there are the ones to keep; they are restored once the layout
 * has run, before the browser paints.
 */
export function useKeepDockWidthsOnLeftResize(apiRef: MutableRefObject<DockviewApi | null>) {
  useEffect(() => {
    const api = apiRef.current;
    const leftGroup = api?.getEdgeGroup('left');
    if (!api || !leftGroup) return;
    let leftWidth = leftGroup.width;
    const subscription = leftGroup.onDidDimensionsChange(({ width }) => {
      const delta = width - leftWidth;
      leftWidth = width;
      if (delta === 0) return;
      const center = api.getPanel(PANEL_CENTER)?.group;
      if (!center) return;
      const docks = api.groups.filter((group) => !isCenterColumn(group) && !isEdge(group));
      if (docks.length === 0) return;
      const kept = new Map(docks.map((group) => [group.id, group.width]));
      const centerWidth = center.width - delta;
      queueMicrotask(() => {
        const boxes = docks.map((group) => {
          const rect = group.element.getBoundingClientRect();
          return { id: group.id, left: rect.left, right: rect.right };
        });
        const centerRight = center.element.getBoundingClientRect().right;
        for (const id of planDockRestore(centerRight, boxes)) {
          const group = docks.find((dock) => dock.id === id);
          const keptWidth = kept.get(id);
          if (group && keptWidth !== undefined && group.width !== keptWidth) {
            group.api.setSize({ width: keptWidth });
          }
        }
        if (centerWidth > 0 && center.width !== centerWidth) {
          center.api.setSize({ width: centerWidth });
        }
      });
    });
    return () => subscription.dispose();
  }, [apiRef]);
}
