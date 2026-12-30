export const LOAD_MORE_THRESHOLD_PX = 200;
export const STICKY_BOTTOM_THRESHOLD_PX = 80;
// An upward scroll within this long after wheel/touch/pointer/key input is the
// user's: it releases the bottom pin even inside STICKY_BOTTOM_THRESHOLD_PX.
export const USER_SCROLL_INTENT_MS = 250;
// A move this small is the grid's nudge of a column that came back on screen
// (1px, rounded by the browser), not a scroll away from the bottom.
const SCROLL_NUDGE_PX = 2;

/**
 * Whether the view has left the bottom pin after a scroll event.
 *
 * Distance alone is not enough: one wheel notch moves about 40px, inside
 * STICKY_BOTTOM_THRESHOLD_PX, so the view still counted as pinned and the next
 * growth of the content pulled it back down (it shook and never left the
 * bottom). Inside the threshold the user's own direction decides, and a move
 * with no input behind it (scroll anchoring, a clamp) changes nothing.
 *
 * Past the threshold only an upward move leaves the pin. Content that grew
 * between a pin and its scroll event is just as far from the bottom, with the
 * offset where the pin put it: that is not the user, and the thread goes on
 * following.
 */
export function resolveScrolledUp({
  wasScrolledUp,
  distanceFromBottom,
  previousScrollTop,
  scrollTop,
  userInput,
}: {
  wasScrolledUp: boolean;
  distanceFromBottom: number;
  previousScrollTop: number;
  scrollTop: number;
  /** Wheel, touch, pointer or key input came just before this scroll event. */
  userInput: boolean;
}) {
  if (distanceFromBottom > STICKY_BOTTOM_THRESHOLD_PX) {
    return wasScrolledUp || previousScrollTop - scrollTop > SCROLL_NUDGE_PX;
  }
  if (distanceFromBottom <= 1) return false;
  if (userInput && scrollTop < previousScrollTop) return true;
  if (userInput && scrollTop > previousScrollTop) return false;
  return wasScrolledUp;
}

export function getDistanceFromBottom(viewport: HTMLDivElement) {
  return Math.max(0, viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight);
}

/**
 * What is missing from `height` to end on a whole device pixel.
 *
 * Rows have fractional heights and a scroll offset cannot, so a view pinned to
 * the bottom of the content moved by the rounded-off fraction each time rows
 * mounted out of view: the text shook by up to a pixel while a thread opened.
 */
export function devicePixelGap(height: number, devicePixelRatio: number): number {
  const ratio = devicePixelRatio > 0 ? devicePixelRatio : 1;
  const pixels = height * ratio;
  // Layout heights are multiples of 1/64: less than that is float noise.
  const missing = Math.ceil(pixels - 1 / 128) - pixels;
  return Math.max(0, missing) / ratio;
}

interface PixelGaps {
  content: number;
  dock: number;
}

/**
 * The space to add above the content and above the dock, so that the scroll
 * ends on a whole device pixel.
 *
 * The content's own gap keeps the text still while the view is pinned. The
 * dock's covers the rest: the browser rounds the last scroll offset, so with a
 * fractional total the sticky dock left its place by up to a pixel each time
 * the view reached the bottom.
 */
export function pixelGaps({
  content,
  dock,
  viewport,
  overflows,
  contentGap,
  devicePixelRatio,
}: {
  content: number;
  dock: number;
  viewport: number;
  overflows: boolean;
  /** The gap the content has and must keep, or `null` to work it out. */
  contentGap: number | null;
  devicePixelRatio: number;
}): PixelGaps {
  if (!overflows) return { content: contentGap ?? 0, dock: 0 };
  const above = contentGap ?? devicePixelGap(content, devicePixelRatio);
  return {
    content: above,
    dock: devicePixelGap(above + content + dock - viewport, devicePixelRatio),
  };
}
