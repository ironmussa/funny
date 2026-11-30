import { describe, expect, test } from 'bun:test';

import {
  columnOfThread,
  scrollLeftToReveal,
} from '@/components/live-columns/use-grid-reveal-column';

describe('scrollLeftToReveal', () => {
  test('a fully visible column needs no scroll', () => {
    expect(scrollLeftToReveal({ scrollLeft: 0, width: 1000, colLeft: 500, colWidth: 500 })).toBe(
      null,
    );
  });

  test('a column past the right edge scrolls until its right edge shows', () => {
    expect(scrollLeftToReveal({ scrollLeft: 0, width: 1000, colLeft: 1000, colWidth: 500 })).toBe(
      500,
    );
  });

  test('a column before the left edge scrolls to its left edge', () => {
    expect(scrollLeftToReveal({ scrollLeft: 800, width: 1000, colLeft: 0, colWidth: 500 })).toBe(0);
  });

  test('a margin keeps the grid padding visible beside the column', () => {
    expect(
      scrollLeftToReveal({ scrollLeft: 0, width: 1000, colLeft: 1000, colWidth: 500, margin: 8 }),
    ).toBe(508);
    expect(
      scrollLeftToReveal({ scrollLeft: 0, width: 1000, colLeft: 495, colWidth: 500, margin: 8 }),
    ).toBe(3);
  });

  test('a column wider than the view aligns on its left edge', () => {
    expect(scrollLeftToReveal({ scrollLeft: 0, width: 400, colLeft: 500, colWidth: 500 })).toBe(
      500,
    );
  });
});

describe('columnOfThread', () => {
  const cells = { '0': 'a', '3': 'b', '5': 'c' };

  test('finds the column of a placed thread', () => {
    expect(columnOfThread(cells, 'b', 3)).toBe(0);
    expect(columnOfThread(cells, 'c', 3)).toBe(2);
  });

  test('null for a thread not in the grid or no thread', () => {
    expect(columnOfThread(cells, 'x', 3)).toBe(null);
    expect(columnOfThread(cells, null, 3)).toBe(null);
  });
});
