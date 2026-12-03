/**
 * Whether the grid view is shown, for code outside React (realtime handlers,
 * the terminal scope, the thread context of API calls).
 *
 * The URL alone names the grid (`/threads`): this is a mirror of it, written
 * by `useRouteSync` while it renders each location, the same way as
 * `getUrlThreadId`. React code reads `useGridOpen()` instead. Never write it
 * from anywhere else: opening or closing the grid is a navigation.
 */
let gridRoute = false;

export function isGridRoute(): boolean {
  return gridRoute;
}

/** Called by `useRouteSync` (and tests) with the current route. */
export function setGridRoute(open: boolean): void {
  gridRoute = open;
}
