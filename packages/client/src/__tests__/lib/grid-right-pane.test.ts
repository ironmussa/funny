import { describe, test, expect } from 'bun:test';

import { effectiveThreadId, rightPaneProjectId } from '@/lib/grid-right-pane';

describe('effectiveThreadId', () => {
  test('uses the grid selection while the grid is open', () => {
    expect(effectiveThreadId(true, 'grid-thread', 'url-thread')).toBe('grid-thread');
  });

  test('is null in the grid when nothing is selected', () => {
    expect(effectiveThreadId(true, null, 'url-thread')).toBeNull();
  });

  test('uses the URL thread when the grid is closed (no leak)', () => {
    // Even with a stale grid selection present, a closed grid must not affect
    // the app-level thread context.
    expect(effectiveThreadId(false, 'grid-thread', 'url-thread')).toBe('url-thread');
    expect(effectiveThreadId(false, 'grid-thread', null)).toBeNull();
  });
});

describe('rightPaneProjectId', () => {
  test('uses the grid thread project while the grid is open', () => {
    expect(rightPaneProjectId(true, 'grid-thread', 'grid-proj', 'store-proj')).toBe('grid-proj');
  });

  test('is null in the grid when the selected thread has no project', () => {
    expect(rightPaneProjectId(true, 'grid-thread', null, 'store-proj')).toBeNull();
  });

  test('falls back to the store project in the grid when no thread is selected', () => {
    expect(rightPaneProjectId(true, null, null, 'store-proj')).toBe('store-proj');
  });

  test('uses the store project when the grid is closed (no leak)', () => {
    expect(rightPaneProjectId(false, 'grid-thread', 'grid-proj', 'store-proj')).toBe('store-proj');
  });
});
