/**
 * Room for the pane toggles in the headers. The toggles (`PaneToggles`) stay
 * fixed at the top corners while panes hide, split and scroll under them, so
 * which header lies under a corner changes: the thread list's, a grid
 * column's, the workbench's tab bar. A header takes part with
 * `ref={cornerClearance}` and the `CORNER_CLEARANCE` classes; the one under a
 * corner gets `data-corner-left` / `data-corner-right` and pads that end.
 *
 * The attribute is written on the element, not through React state, so a grid
 * scrolled sideways re-renders nothing, and an observer measures it, so
 * scrolling forces no layout.
 */

export type PaneCorner = 'left' | 'right';

/** Pads the end of a header that is under a toggle. The width is the toggle's (`w-10`). */
export const CORNER_CLEARANCE = 'data-[corner-left]:pl-10 data-[corner-right]:pr-10';

/**
 * The box watched at the corner: smaller than the toggle (2.5rem, 30px at the
 * smallest font size), so a header beside or below the toggle is clear.
 */
const CORNER_PX = 24;

const attributeOf = (corner: PaneCorner) => `data-corner-${corner}`;

const headers = new Set<Element>();
const observers = new Set<IntersectionObserver>();

/** Ref callback of a header that may lie under a pane toggle. */
export function cornerClearance(header: HTMLElement | null): (() => void) | undefined {
  if (!header) return undefined;
  headers.add(header);
  observers.forEach((observer) => observer.observe(header));
  return () => {
    headers.delete(header);
    observers.forEach((observer) => observer.unobserve(header));
  };
}

function markUnderCorner(entry: IntersectionObserverEntry, attribute: string) {
  const { width, height } = entry.intersectionRect;
  // `isIntersecting` alone is also true for a header that only touches the box.
  entry.target.toggleAttribute(attribute, entry.isIntersecting && width > 0 && height > 0);
}

/** Watches a top corner of `region` and marks the headers under it, until the returned stop. */
export function watchCorner(region: HTMLElement, corner: PaneCorner): () => void {
  if (typeof IntersectionObserver === 'undefined') return () => {};
  const attribute = attributeOf(corner);
  let observer: IntersectionObserver | null = null;

  const stopObserver = () => {
    if (!observer) return;
    observer.disconnect();
    observers.delete(observer);
  };
  // The observer's root is the region cut down to the corner, so it depends on the region's size.
  const observe = () => {
    stopObserver();
    const bottom = CORNER_PX - region.clientHeight;
    const side = CORNER_PX - region.clientWidth;
    const next = new IntersectionObserver(
      (entries) => entries.forEach((entry) => markUnderCorner(entry, attribute)),
      {
        root: region,
        rootMargin:
          corner === 'left' ? `0px ${side}px ${bottom}px 0px` : `0px 0px ${bottom}px ${side}px`,
      },
    );
    observer = next;
    observers.add(next);
    headers.forEach((header) => next.observe(header));
  };

  // It reports the region's size at once, after the frame's layout and before its paint: read here,
  // while a view comes back, the size made the browser lay the whole page out twice.
  const resize = new ResizeObserver(observe);
  resize.observe(region);
  return () => {
    resize.disconnect();
    stopObserver();
    headers.forEach((header) => header.removeAttribute(attribute));
  };
}
