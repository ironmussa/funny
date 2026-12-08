import { describe, expect, test } from 'bun:test';

import { createInMemoryPlatform } from '@funny/client-core/testing';

import {
  MAX_NATIVE_GRID_COLUMNS,
  NATIVE_GRID_STORAGE_KEY,
  NativeThreadGridService,
  resolveNativeThreadGrid,
  withGridColumn,
  withoutGridColumn,
} from '../thread-grid-state';

describe('native thread grid', () => {
  test('reads only a valid stored grid', () => {
    expect(resolveNativeThreadGrid(null)).toEqual({ view: 'thread', columns: [] });
    expect(resolveNativeThreadGrid('not json')).toEqual({ view: 'thread', columns: [] });
    expect(resolveNativeThreadGrid('[1,2]')).toEqual({ view: 'thread', columns: [] });
    expect(
      resolveNativeThreadGrid(JSON.stringify({ view: 'grid', columns: ['a', 3, '', 'b', 'a'] })),
    ).toEqual({ view: 'grid', columns: ['a', 'b'] });
    expect(resolveNativeThreadGrid(JSON.stringify({ view: 'other', columns: 'a' }))).toEqual({
      view: 'thread',
      columns: [],
    });
  });

  test('a thread keeps its column, a new one goes last, a full grid drops its first', () => {
    const columns = withGridColumn(['a', 'b'], 'c');
    expect(columns).toEqual(['a', 'b', 'c']);
    expect(withGridColumn(columns, 'a')).toBe(columns);
    const full = Array.from({ length: MAX_NATIVE_GRID_COLUMNS }, (_, index) => `t${index}`);
    const overflowed = withGridColumn(full, 'new');
    expect(overflowed).toHaveLength(MAX_NATIVE_GRID_COLUMNS);
    expect(overflowed[0]).toBe('t1');
    expect(overflowed.at(-1)).toBe('new');
    expect(withoutGridColumn(['a', 'b'], 'a')).toEqual(['b']);
  });

  test('persists the view and the columns, and forgets the columns on clear', () => {
    const host = createInMemoryPlatform();
    const grid = new NativeThreadGridService(host.platform.storage);
    grid.addColumn('a');
    grid.addColumn('b');
    grid.setView('grid');
    expect(JSON.parse(host.controls.storageSnapshot()[NATIVE_GRID_STORAGE_KEY] ?? '{}')).toEqual({
      view: 'grid',
      columns: ['a', 'b'],
    });
    const reopened = new NativeThreadGridService(host.platform.storage);
    expect(reopened.current()).toEqual({ view: 'grid', columns: ['a', 'b'] });
    grid.removeColumn('a');
    expect(grid.current().columns).toEqual(['b']);
    grid.clear();
    expect(grid.current()).toEqual({ view: 'grid', columns: [] });
    grid.dispose();
    reopened.dispose();
  });
});
