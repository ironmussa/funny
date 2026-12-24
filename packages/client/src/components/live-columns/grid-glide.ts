/**
 * The grid's glide to a column, and who waits for it to end.
 *
 * The browser's own smooth scroll took about a second whatever the distance,
 * and a conversation that landed in the middle of it (140-380 ms without a
 * frame) stopped the grid and then made it jump. So the glide is short and
 * timed here, and what renders a lot waits for its end (`afterGridGlide`). The
 * wait is bounded: a glide ends by its duration, by the user taking over the
 * scroll, or, where the page gets no frames, by a timer.
 */

import { afterPaint } from '@/lib/after-paint';

/** How long the grid takes to reach a column. */
export const GRID_GLIDE_MS = 280;
/** A glide that got no frames (a covered window) is ended this long after its time. */
const NO_FRAME_MARGIN_MS = 250;
/** How long anything waits at most, when one glide follows another. */
export const MAX_GLIDE_WAIT_MS = 700;

/** Stops the glide under way, without telling who waits for it. */
let cancelGlide: (() => void) | null = null;
const waiting = new Set<() => void>();

/** Runs `fn` when the grid stands still: now, or once the end of its glide is painted. */
export function afterGridGlide(fn: () => void): void {
  if (!cancelGlide && waiting.size === 0) {
    fn();
    return;
  }
  const run = () => {
    clearTimeout(limit);
    waiting.delete(run);
    fn();
  };
  const limit = setTimeout(run, MAX_GLIDE_WAIT_MS);
  waiting.add(run);
}

function releaseWaiting(): void {
  for (const run of [...waiting]) run();
}

/** Whether the user takes the sideways scroll: a wheel over a column scrolls its thread. */
function takesTheScroll(event: Event): boolean {
  if (event instanceof WheelEvent) {
    return event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY);
  }
  // A press on the scroll container itself is one on its scrollbar.
  return event.type === 'touchstart' || event.target === event.currentTarget;
}

/** Fast at first, slowing into place, as the click asked for the move. */
function easeOut(progress: number): number {
  return 1 - (1 - progress) ** 3;
}

/**
 * Scrolls `container` sideways to `left`: gliding, or in one step for a user
 * who asked the system for less motion. A glide already under way gives way to
 * this one, from wherever it got to.
 */
export function glideGridTo(container: HTMLElement, left: number): void {
  cancelGlide?.();

  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    container.scrollLeft = left;
    releaseWaiting();
    return;
  }

  const from = container.scrollLeft;
  const startedAt = performance.now();
  const listeners = new AbortController();
  let frame = 0;
  const cancel = () => {
    cancelAnimationFrame(frame);
    clearTimeout(noFrames);
    listeners.abort();
    cancelGlide = null;
  };
  const arrive = () => {
    cancel();
    container.scrollLeft = left;
    // This is inside a frame: what waits would run before the arrival shows.
    afterPaint(() => {
      if (!cancelGlide) releaseWaiting();
    });
  };
  const onUserInput = (event: Event) => {
    if (!takesTheScroll(event)) return;
    cancel();
    releaseWaiting();
  };
  const step = () => {
    const progress = (performance.now() - startedAt) / GRID_GLIDE_MS;
    if (progress >= 1) {
      arrive();
      return;
    }
    container.scrollLeft = from + (left - from) * easeOut(progress);
    frame = requestAnimationFrame(step);
  };
  const noFrames = setTimeout(arrive, GRID_GLIDE_MS + NO_FRAME_MARGIN_MS);
  const options = { passive: true, signal: listeners.signal };
  container.addEventListener('wheel', onUserInput, options);
  container.addEventListener('touchstart', onUserInput, options);
  container.addEventListener('pointerdown', onUserInput, options);
  cancelGlide = cancel;
  frame = requestAnimationFrame(step);
}
