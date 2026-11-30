import { describe, expect, test } from 'bun:test';

import { isGridThreadSearchKey } from '@/components/live-columns/use-grid-thread-search';

const key = (over: Partial<KeyboardEvent>) =>
  ({
    key: 'l',
    code: 'KeyL',
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...over,
  }) as KeyboardEvent;

describe('isGridThreadSearchKey', () => {
  test('matches Ctrl+Alt+L and Ctrl+Shift+L', () => {
    expect(isGridThreadSearchKey(key({ ctrlKey: true, altKey: true }))).toBe(true);
    expect(isGridThreadSearchKey(key({ ctrlKey: true, shiftKey: true, key: 'L' }))).toBe(true);
    // AltGr layouts change `key`; `code` still says L.
    expect(isGridThreadSearchKey(key({ ctrlKey: true, altKey: true, key: '¬' }))).toBe(true);
  });

  test('ignores other combinations', () => {
    expect(isGridThreadSearchKey(key({ ctrlKey: true }))).toBe(false);
    expect(isGridThreadSearchKey(key({ altKey: true }))).toBe(false);
    expect(isGridThreadSearchKey(key({ ctrlKey: true, altKey: true, shiftKey: true }))).toBe(false);
    expect(isGridThreadSearchKey(key({ ctrlKey: true, altKey: true, metaKey: true }))).toBe(false);
    expect(
      isGridThreadSearchKey(key({ ctrlKey: true, altKey: true, key: 'k', code: 'KeyK' })),
    ).toBe(false);
  });
});
