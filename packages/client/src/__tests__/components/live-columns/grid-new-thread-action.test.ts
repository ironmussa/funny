import { describe, expect, test } from 'bun:test';

import { gridNewThreadAction } from '@/components/live-columns/use-grid-new-column-shortcut';

const key = (over: Partial<KeyboardEvent>) => ({
  key: 'n',
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...over,
});

describe('gridNewThreadAction', () => {
  test('Alt+N replaces the selected column', () => {
    expect(gridNewThreadAction(key({ altKey: true }))).toBe('replace-column');
  });

  test('Alt+Shift+N adds a new column', () => {
    expect(gridNewThreadAction(key({ altKey: true, shiftKey: true, key: 'N' }))).toBe('new-column');
  });

  test('other combinations are not grid shortcuts', () => {
    expect(gridNewThreadAction(key({}))).toBeNull();
    expect(gridNewThreadAction(key({ altKey: true, ctrlKey: true }))).toBeNull();
    expect(gridNewThreadAction(key({ altKey: true, metaKey: true }))).toBeNull();
    expect(gridNewThreadAction(key({ altKey: true, key: 'm' }))).toBeNull();
  });
});
