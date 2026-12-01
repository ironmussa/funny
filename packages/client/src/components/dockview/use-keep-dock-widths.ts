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
  width: number;
  children: readonly { width: number }[];
  resizeChild(index: number, size: number): void;
}

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null;

function isGridRoot(value: unknown): value is GridRoot {
  return (
    isObject(value) &&
    'orientation' in value &&
    typeof value.orientation === 'string' &&
    'width' in value &&
    typeof value.width === 'number' &&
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

/** The width of every group and of the center's column, after a layout. */
interface DockWidths {
  groups: Map<string, number>;
  column: number;
}

function readWidths(api: DockviewApi, center: DockviewGroupPanel): DockWidths {
  return {
    groups: new Map(api.groups.map((group) => [group.id, group.width])),
    column: centerColumn(api, center).width,
  };
}

/**
 * Gives the docks beside the center their widths from before the grid changed
 * width, and the center's column what is left.
 */
function restoreDockWidths(
  api: DockviewApi,
  center: DockviewGroupPanel,
  before: DockWidths,
  delta: number,
) {
  const docks = api.groups.filter(
    (group) => !isCenterColumn(group) && !isEdge(group) && (before.groups.get(group.id) ?? 0) > 0,
  );
  if (docks.length === 0) return;
  const boxes = docks.map((group) => {
    const rect = group.element.getBoundingClientRect();
    return { id: group.id, left: rect.left, right: rect.right };
  });
  const plan = planDockRestore(center.element.getBoundingClientRect().right, boxes);
  const restore = () => {
    for (const id of plan) {
      const group = docks.find((dock) => dock.id === id);
      const width = before.groups.get(id);
      if (group && width !== undefined && group.width !== width) group.api.setSize({ width });
    }
  };
  restore();
  const columnWidth = before.column + delta;
  if (columnWidth > 0) centerColumn(api, center).setWidth(columnWidth);
  // A dock in the center's own row is rescaled with the column: give it its width back.
  restore();
}

/**
 * Keeps the docks beside the center (the right pane, the browser, the side
 * docks) at their width whenever the grid changes width: the left sidebar
 * dragged, collapsed or expanded, the app's sidebar dragged or collapsed, the
 * window resized. The center alone takes or gives the space.
 *
 * Dockview lays the grid out proportionally, so without this the right pane's
 * sash moved with any of those. Every layout fires the groups' dimension
 * events; once per microtask (after the layout, before the browser paints)
 * the grid's width is compared with the last one. Unchanged, the widths are
 * recorded as the ones to keep (a dock was resized, opened or closed);
 * changed, the recorded widths are given back.
 */
export function keepDockWidthsOnGridResize(api: DockviewApi): { dispose(): void } | undefined {
  const root = gridRoot(api);
  if (!root) return undefined;
  const centerGroup = () => api.getPanel(PANEL_CENTER)?.group;
  let gridWidth = root.width;
  const initialCenter = centerGroup();
  let widths = initialCenter ? readWidths(api, initialCenter) : undefined;
  let pending = false;

  const settle = () => {
    pending = false;
    const center = centerGroup();
    if (!center) return;
    const delta = root.width - gridWidth;
    gridWidth = root.width;
    if (delta !== 0 && widths && gridWidth - delta > 0)
      restoreDockWidths(api, center, widths, delta);
    widths = readWidths(api, center);
  };
  const schedule = () => {
    if (pending) return;
    pending = true;
    queueMicrotask(settle);
  };

  const subscriptions = new Map<string, { dispose(): void }>();
  const watch = (group: DockviewGroupPanel) => {
    if (!subscriptions.has(group.id))
      subscriptions.set(group.id, group.api.onDidDimensionsChange(schedule));
  };
  api.groups.forEach(watch);
  const added = api.onDidAddGroup((group) => {
    watch(group);
    schedule();
  });
  const removed = api.onDidRemoveGroup((group) => {
    subscriptions.get(group.id)?.dispose();
    subscriptions.delete(group.id);
    schedule();
  });
  return {
    dispose() {
      added.dispose();
      removed.dispose();
      for (const subscription of subscriptions.values()) subscription.dispose();
      subscriptions.clear();
    },
  };
}

/** {@link keepDockWidthsOnGridResize} for the layout's lifetime. */
export function useKeepDockWidthsOnGridResize(apiRef: MutableRefObject<DockviewApi | null>) {
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    const subscription = keepDockWidthsOnGridResize(api);
    return () => subscription?.dispose();
  }, [apiRef]);
}
