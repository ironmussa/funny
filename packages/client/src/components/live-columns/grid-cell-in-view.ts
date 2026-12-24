/** The attribute that names the thread of a grid cell. */
export const GRID_CELL_THREAD_ATTR = 'data-grid-thread';

/** The attribute on the grid's scroll container. */
export const GRID_SCROLLER_ATTR = 'data-grid-scroller';

/**
 * Whether the thread's grid cell is in the part of the grid the user sees.
 * False for a thread with no cell. For code outside React: it measures the page.
 */
export function gridCellInView(threadId: string): boolean {
  const cell = document.querySelector(`[${GRID_CELL_THREAD_ATTR}="${CSS.escape(threadId)}"]`);
  const scroller = cell?.closest(`[${GRID_SCROLLER_ATTR}]`);
  if (!cell || !scroller) return false;
  const cellBox = cell.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  return cellBox.left < view.right && cellBox.right > view.left;
}
