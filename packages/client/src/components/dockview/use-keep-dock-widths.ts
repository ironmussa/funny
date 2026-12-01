import { type DockviewApi, type DockviewGroupPanel, getGridLocation } from 'dockview-react';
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

/** The grid's root row, which dockview keeps private. */
interface GridRoot {
  orientation: string;
  children: readonly { width: number }[];
  resizeChild(index: number, size: number): void;
}

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null;

function isGridRoot(value: unknown): value is GridRoot {
  return (
    isObject(value) &&
    'orientation' in value &&
    typeof value.orientation === 'string' &&
    'children' in value &&
    Array.isArray(value.children) &&
    'resizeChild' in value &&
    typeof value.resizeChild === 'function'
  );
}

/** `api.component.gridview.root`, checked at run time since none of it is public. */
function gridRoot(api: DockviewApi): GridRoot | undefined {
  const holder: object = api;
  const component = 'component' in holder ? holder.component : undefined;
  const gridview = isObject(component) && 'gridview' in component ? component.gridview : undefined;
  const root = isObject(gridview) && 'root' in gridview ? gridview.root : undefined;
  return isGridRoot(root) ? root : undefined;
}

/** The center's path in the grid, or none when it is not laid out in one. */
function gridLocation(element: HTMLElement): number[] {
  try {
    return getGridLocation(element);
  } catch {
    return [];
  }
}

/**
 * The center's column in the grid's root row, with its width and a setter.
 *
 * A group's `setSize` only resizes it inside its parent row. When a dock
 * (even a hidden one) shares the center's row above the terminal, the center
 * is nested in that column and its own `setSize` cannot change the column, so
 * the column is resized through the root row. Either way the difference goes
 * to the last column, as dockview hands it there.
 */
function centerColumn(api: DockviewApi, center: DockviewGroupPanel) {
  const location = gridLocation(center.element);
  const index = location[0];
  const root = gridRoot(api);
  if (location.length <= 1 || !root || root.orientation !== 'HORIZONTAL' || !root.children[index]) {
    return {
      width: center.width,
      setWidth: (width: number) => {
        if (center.width !== width) center.api.setSize({ width });
      },
    };
  }
  return {
    width: root.children[index].width,
    setWidth: (width: number) => {
      if (root.children[index]?.width !== width) root.resizeChild(index, width);
    },
  };
}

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
export function keepDockWidthsOnLeftResize(api: DockviewApi): { dispose(): void } | undefined {
  const leftGroup = api.getEdgeGroup('left');
  if (!leftGroup) return undefined;
  let leftWidth = leftGroup.width;
  return leftGroup.onDidDimensionsChange(({ width }) => {
    const delta = width - leftWidth;
    leftWidth = width;
    if (delta === 0) return;
    const center = api.getPanel(PANEL_CENTER)?.group;
    if (!center) return;
    const docks = api.groups.filter((group) => !isCenterColumn(group) && !isEdge(group));
    if (docks.length === 0) return;
    const kept = new Map(docks.map((group) => [group.id, group.width]));
    const column = centerColumn(api, center);
    const columnWidth = column.width - delta;
    queueMicrotask(() => {
      const boxes = docks.map((group) => {
        const rect = group.element.getBoundingClientRect();
        return { id: group.id, left: rect.left, right: rect.right };
      });
      const centerRight = center.element.getBoundingClientRect().right;
      const plan = planDockRestore(centerRight, boxes);
      const restore = () => {
        for (const id of plan) {
          const group = docks.find((dock) => dock.id === id);
          const keptWidth = kept.get(id);
          if (group && keptWidth !== undefined && group.width !== keptWidth) {
            group.api.setSize({ width: keptWidth });
          }
        }
      };
      restore();
      if (columnWidth > 0) column.setWidth(columnWidth);
      // A dock in the center's own row is rescaled with the column: give it its width back.
      restore();
    });
  });
}

/** {@link keepDockWidthsOnLeftResize} for the layout's lifetime. */
export function useKeepDockWidthsOnLeftResize(apiRef: MutableRefObject<DockviewApi | null>) {
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    const subscription = keepDockWidthsOnLeftResize(api);
    return () => subscription?.dispose();
  }, [apiRef]);
}
