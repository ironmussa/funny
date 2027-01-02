import { useEffect, type RefObject } from 'react';

/**
 * How far past the grid's visible edges a column keeps rendering: one column,
 * so a column scrolled in sideways is drawn before it shows.
 */
export const OFFSCREEN_COLUMN_MARGIN_PX = 650;

/** The attribute that skips a column's rendering (`content-visibility: hidden`). */
export const OFFSCREEN_COLUMN_ATTR = 'data-offscreen';

/** The attribute that marks a grid column for {@link useGridOffscreenColumns}. */
export const GRID_COLUMN_ATTR = 'data-grid-column';

/**
 * The attribute that marks a scroll container inside a column that must be
 * nudged when the column comes back on screen ({@link nudgeScroller}).
 */
export const REVEAL_SCROLLER_ATTR = 'data-reveal-scroller';

/**
 * Moves a scroller by one pixel for one frame, then puts it back.
 *
 * A scroller inside a column that was `content-visibility: hidden` came back
 * blank: Chrome did not repaint its layer, and the message rows' intersection
 * observer did not report them near again, until the scroll offset changed.
 * The user had to scroll vertically to see the thread. A real offset change is
 * what fixes both, so the scroller gets one. It is not user input, so the
 * stream does not count it as scrolling up, and the position it saves is the
 * restored one. A scroller that moved meanwhile stays where it went: a thread
 * that grew while hidden follows its bottom as soon as it is laid out again.
 */
function nudgeScroller(scroller: HTMLElement) {
  const max = scroller.scrollHeight - scroller.clientHeight;
  if (max <= 0) return;
  const top = scroller.scrollTop;
  const atBottom = top >= max - 1;
  scroller.scrollTop = top > 0 ? top - 1 : top + 1;
  // Read back: the browser may round the offset it was given.
  const nudgedTop = scroller.scrollTop;
  // Two frames: the moved offset must be rendered once before it is undone.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (scroller.scrollTop !== nudgedTop) return;
      scroller.scrollTop = atBottom ? scroller.scrollHeight : top;
    }),
  );
}

function unhideColumn(column: Element) {
  if (!column.hasAttribute(OFFSCREEN_COLUMN_ATTR)) return;
  column.removeAttribute(OFFSCREEN_COLUMN_ATTR);
  column.querySelectorAll<HTMLElement>(`[${REVEAL_SCROLLER_ATTR}]`).forEach(nudgeScroller);
}

/** Draws the hidden column around `element` again, for an element about to be focused. */
export function showOffscreenColumn(element: Element): void {
  const column = element.closest(`[${GRID_COLUMN_ATTR}]`);
  if (column) unhideColumn(column);
}

/**
 * Marks a column off screen or back on screen, from one intersection entry.
 *
 * The column that holds the focus is never hidden: the browser drops the focus
 * of an element whose rendering is skipped. A column just added past the edge
 * takes the caret in its prompt before the grid glides to it, and lost it here.
 */
function applyColumnVisibility(
  entry: Pick<IntersectionObserverEntry, 'isIntersecting' | 'target'>,
  onColumnShown: (column: Element) => void,
) {
  const { target } = entry;
  if (!entry.isIntersecting) {
    if (target.contains(document.activeElement)) return;
    target.setAttribute(OFFSCREEN_COLUMN_ATTR, '');
    return;
  }
  // Also for a column with no mark: a change of columns clears every mark.
  onColumnShown(target);
  unhideColumn(target);
}

/**
 * Skips the rendering of the grid columns scrolled out of view sideways.
 *
 * `content-visibility: auto` on the columns is not enough: Chrome keeps
 * rendering content up to a viewport away from each edge, so with 650px
 * columns every column of a wide grid stays painted (7 columns measured 102
 * compositor layers, 45 with the off-screen ones hidden). A column past
 * {@link OFFSCREEN_COLUMN_MARGIN_PX} gets `content-visibility: hidden`: it
 * stays mounted, so its scroll position, composer and terminal survive, but it
 * is neither laid out nor painted. The attribute is written on the element,
 * not through React state, so hiding a column never re-renders it.
 *
 * `onColumnShown` runs for each column on screen or about to be. Pass a stable function.
 */
export function useGridOffscreenColumns(
  containerRef: RefObject<HTMLElement | null>,
  columnKey: string,
  onColumnShown: (column: Element) => void,
): void {
  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => entries.forEach((entry) => applyColumnVisibility(entry, onColumnShown)),
      {
        root: container,
        rootMargin: `0px ${OFFSCREEN_COLUMN_MARGIN_PX}px`,
      },
    );
    const columns = container.querySelectorAll<HTMLElement>(`[${GRID_COLUMN_ATTR}]`);
    columns.forEach((column) => observer.observe(column));

    return () => {
      observer.disconnect();
      // A column observed again starts visible until its first entry arrives.
      columns.forEach((column) => column.removeAttribute(OFFSCREEN_COLUMN_ATTR));
    };
  }, [containerRef, columnKey, onColumnShown]);
}
