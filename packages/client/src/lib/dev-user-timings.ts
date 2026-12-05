/**
 * React's development build records every component render as a
 * `performance.measure` entry (the "Components ⚛" track of the Performance
 * panel), each with the props that changed. The browser keeps User Timing
 * entries until they are cleared and React never clears them, so a tab left
 * open on a busy view (the grid with running agents) kept every render it had
 * ever done: about 180,000 entries and 140 MB after 23 minutes.
 *
 * A Performance panel recording takes the entries as they are emitted, so
 * clearing the buffer does not empty the tracks of a recording. Production
 * builds of React emit none.
 */

/** The part of `Performance` the clearing needs. */
type UserTimingBuffer = Pick<Performance, 'clearMeasures' | 'clearMarks'>;

const CLEAR_INTERVAL_MS = 30_000;

/** Empties the User Timing buffer every `intervalMs`; the returned function stops it. */
export function keepUserTimingsBounded(
  buffer: UserTimingBuffer = performance,
  intervalMs = CLEAR_INTERVAL_MS,
): () => void {
  const timer = setInterval(() => {
    buffer.clearMeasures();
    buffer.clearMarks();
  }, intervalMs);
  return () => clearInterval(timer);
}
