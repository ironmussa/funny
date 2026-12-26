import { createNearObserver, type ObserveNear } from './frozen-message-context';

/** The attribute that turns off the edge fades inside a row (`globals.css`). */
const EDGE_FADES_OFF_ATTR = 'data-edge-fades-off';

/** A fade is back before its row shows, so it is never seen to appear. */
const FADE_MARGIN_PX = 200;

/**
 * One observer for every list. Its root is the window, not the list's scroller:
 * a grid column scrolled out sideways is off screen too. `scrollMargin` is the
 * margin inside the scrollers in between, which `rootMargin` does not reach.
 */
let observeOnScreen: ObserveNear | null = null;

/**
 * Drops the edge fades of a message row's code blocks and diffs while the row is
 * off screen. Returns how to stop.
 *
 * Each fade is a CSS mask on a scroller, which gives it compositor layers of its
 * own, and the browser arranges every layer again on each scrolled frame. The
 * list keeps rows mounted well past the viewport, in every grid column: with four
 * columns those masks were about half of that work. The attribute is written on
 * the element, not through React state, so scrolling re-renders no row for it.
 */
export function dropEdgeFadesOffscreen(row: HTMLElement): () => void {
  if (typeof IntersectionObserver === 'undefined') return () => {};
  observeOnScreen ??= createNearObserver(undefined, {
    rootMargin: `${FADE_MARGIN_PX}px`,
    scrollMargin: `${FADE_MARGIN_PX}px`,
  });
  // Off until the observer has seen it: most rows are mounted out of view.
  row.setAttribute(EDGE_FADES_OFF_ATTR, '');
  return observeOnScreen(row, (near) => row.toggleAttribute(EDGE_FADES_OFF_ATTR, !near));
}
