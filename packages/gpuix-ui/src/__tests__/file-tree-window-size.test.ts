import { describe, expect, test } from 'bun:test';

import {
  FILE_TREE_MAX_RETAINED_ROWS,
  FILE_TREE_MIN_RETAINED_ROWS,
  FILE_TREE_SLACK_ROWS,
  fileTreeWindowSizeForViewport,
  fileTreeWindowSizeForVisibleRange,
} from '../file-tree-window';

describe('file tree retained-window sizing', () => {
  test('derives initial capacity from viewport height instead of a fixed window', () => {
    // The visible rows (900 / 25 = 36) plus 24 rows of slack on each side.
    expect(fileTreeWindowSizeForViewport(900, 1_000)).toBe(84);
    expect(fileTreeWindowSizeForViewport(500, 1_000)).toBe(68);
  });

  test('clamps small, malformed, and oversized viewport estimates', () => {
    // A malformed height counts as one visible row, plus the slack on each side.
    expect(fileTreeWindowSizeForViewport(Number.NaN, 1_000)).toBe(1 + 2 * FILE_TREE_SLACK_ROWS);
    expect(fileTreeWindowSizeForViewport(Number.NaN, 1_000)).toBeGreaterThanOrEqual(
      FILE_TREE_MIN_RETAINED_ROWS,
    );
    expect(fileTreeWindowSizeForViewport(10_000, 1_000)).toBe(FILE_TREE_MAX_RETAINED_ROWS);
    expect(fileTreeWindowSizeForViewport(900, 12)).toBe(12);
    expect(fileTreeWindowSizeForViewport(900, 0)).toBe(0);
  });

  test('adds symmetric slack to the native visible range', () => {
    expect(fileTreeWindowSizeForVisibleRange(20, 38, 1_000)).toBe(66);
    expect(fileTreeWindowSizeForVisibleRange(995, 1_200, 1_000)).toBe(53);
    expect(fileTreeWindowSizeForVisibleRange(0, 20, 24)).toBe(24);
  });
});
