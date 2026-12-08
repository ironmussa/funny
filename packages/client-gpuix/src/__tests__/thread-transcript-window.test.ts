import { describe, expect, test } from 'bun:test';

import { retainedWindowSizeFor, THREAD_RETAINED_WINDOW_SIZE } from '../app/thread-transcript';

describe('thread transcript retained window', () => {
  test('grows to hold the visible rows with a buffer on each side, and never shrinks', () => {
    expect(retainedWindowSizeFor(THREAD_RETAINED_WINDOW_SIZE, 10)).toBe(
      THREAD_RETAINED_WINDOW_SIZE,
    );
    // 50 short rows on screen need 50 + 2 × 40 + 4 = 134.
    expect(retainedWindowSizeFor(THREAD_RETAINED_WINDOW_SIZE, 50)).toBe(134);
    expect(retainedWindowSizeFor(134, 10)).toBe(134);
    expect(retainedWindowSizeFor(134, 10_000)).toBe(360);
  });
});
