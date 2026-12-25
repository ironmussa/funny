/**
 * Which threads the user has on screen, for code outside React. See "Focused
 * thread" and "Visible thread" in GLOSSARY.md.
 *
 * - The **focused** thread is the one the tools, the terminal and the shortcuts
 *   act on: the grid's selected column while the grid is shown, else the thread
 *   the URL names (the thread view, a popup over a board, a mobile chat). There
 *   is none anywhere else, and never "the last one visited": the thread store's
 *   `selectedThreadId` / `activeThread` outlive the page that showed them.
 * - The **visible** threads are the ones on screen, focused or not.
 *
 * This is the only place that combines the URL with the grid's selection
 * (`fitness:thread-focus`). React code reads `useFocusedThreadId()`.
 */
import { GRID_CELL_THREAD_ATTR } from '@/components/live-columns/grid-cell-in-view';
import {
  GRID_COLUMN_ATTR,
  OFFSCREEN_COLUMN_ATTR,
} from '@/components/live-columns/use-grid-offscreen-columns';
import { useUIStore } from '@/stores/ui-store';

/** What the URL says about threads. */
export interface ThreadRoute {
  /** The thread the URL names. */
  threadId: string | null;
  /** Whether the URL shows the grid, whose selection is not in the path. */
  grid: boolean;
}

const NO_THREAD_ROUTE: ThreadRoute = { threadId: null, grid: false };

/**
 * A mirror of the URL: `window.location` is not updated by a memory router, and
 * a navigation renders before it is read. Written by the route hooks of the
 * desktop and mobile shells while they render each location, never from
 * anywhere else: opening a thread or the grid is a navigation.
 */
let route = NO_THREAD_ROUTE;

export function setThreadRoute(next: ThreadRoute): void {
  route = next;
}

/** Whether the grid is shown. React code reads `useGridOpen()`. */
export function isGridShown(): boolean {
  return route.grid;
}

/** The rule itself, shared with `useFocusedThreadId`. */
export function resolveFocusedThreadId(
  { grid, threadId }: ThreadRoute,
  gridSelectedThreadId: string | null,
): string | null {
  return grid ? gridSelectedThreadId : threadId;
}

export function focusedThreadId(): string | null {
  return resolveFocusedThreadId(route, useUIStore.getState().gridSelectedThreadId ?? null);
}

export function isThreadFocused(threadId: string): boolean {
  return focusedThreadId() === threadId;
}

/** Whether the URL is the thread's own page, to be left when the thread is gone. */
export function isThreadPage(threadId: string): boolean {
  return !route.grid && route.threadId === threadId;
}

/** The threads of the grid's columns on screen, or less than a column away from it. */
function gridThreadIdsOnScreen(): string[] {
  const cells = document.querySelectorAll(
    `[${GRID_COLUMN_ATTR}]:not([${OFFSCREEN_COLUMN_ATTR}]) [${GRID_CELL_THREAD_ATTR}]`,
  );
  return [...cells].flatMap((cell) => cell.getAttribute(GRID_CELL_THREAD_ATTR) ?? []);
}

/** The threads on screen, the focused one first. Measures the page: not for every event. */
export function visibleThreadIds(): string[] {
  const focused = focusedThreadId();
  const ids = new Set(focused ? [focused] : []);
  if (route.grid) gridThreadIdsOnScreen().forEach((id) => ids.add(id));
  return [...ids];
}
