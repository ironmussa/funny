/**
 * How long to wait for a frame at most. A covered or hidden window produces no
 * animation frames, and the work that waits for one must still happen.
 */
const NO_FRAME_FALLBACK_MS = 250;

/**
 * Runs `fn` once, after the browser painted the next frame (or could not).
 * Returns how to cancel it.
 */
export function afterPaint(fn: () => void): () => void {
  let done = false;
  const cancel = () => {
    done = true;
    clearTimeout(fallback);
  };
  const run = () => {
    if (done) return;
    cancel();
    fn();
  };
  const fallback = setTimeout(run, NO_FRAME_FALLBACK_MS);
  // The frame callback runs before the paint: the task after it, after the paint.
  requestAnimationFrame(() => setTimeout(run, 0));
  return cancel;
}
