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

/** Marks a column off screen or back on screen, from one intersection entry. */
export function applyColumnVisibility(
  entry: Pick<IntersectionObserverEntry, 'isIntersecting' | 'target'>,
) {
  if (entry.isIntersecting) entry.target.removeAttribute(OFFSCREEN_COLUMN_ATTR);
  else entry.target.setAttribute(OFFSCREEN_COLUMN_ATTR, '');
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
 */
export function useGridOffscreenColumns(
  containerRef: RefObject<HTMLElement | null>,
  columnKey: string,
): void {
  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver((entries) => entries.forEach(applyColumnVisibility), {
      root: container,
      rootMargin: `0px ${OFFSCREEN_COLUMN_MARGIN_PX}px`,
    });
    const columns = container.querySelectorAll<HTMLElement>(`[${GRID_COLUMN_ATTR}]`);
    columns.forEach((column) => observer.observe(column));

    return () => {
      observer.disconnect();
      // A column observed again starts visible until its first entry arrives.
      columns.forEach((column) => column.removeAttribute(OFFSCREEN_COLUMN_ATTR));
    };
  }, [containerRef, columnKey]);
}
