/**
 * The `nextTask` of the API client (`http.client.handling_ms`): runs the
 * measurement in the next task only if the page stayed visible the whole
 * time. A hidden tab throttles timers, and a tab hidden, frozen or paused at
 * a breakpoint before the timer fired reported tens of seconds: 23 samples of
 * 3 s or more were 444 of the 692 s `threads.get` reported in a day.
 */
interface VisibilitySource {
  readonly visibilityState: DocumentVisibilityState;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
}

export function createVisibleNextTask(
  page: VisibilitySource,
  schedule: (fn: () => void) => void,
): (callback: () => void) => void {
  // Counts visibility changes: a measurement that saw one is dropped.
  let changes = 0;
  page.addEventListener('visibilitychange', () => {
    changes++;
  });
  return (callback) => {
    if (page.visibilityState === 'hidden') return;
    const seen = changes;
    schedule(() => {
      if (changes !== seen || page.visibilityState === 'hidden') return;
      callback();
    });
  };
}
