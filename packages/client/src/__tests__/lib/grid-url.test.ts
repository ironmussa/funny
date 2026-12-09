import { describe, expect, test } from 'bun:test';

import { parseClientRoute } from '@funny/client-core';

import {
  NOT_SYNCED,
  decideGridUrlSync,
  gridThreadOf,
  gridThreadPath,
  withGridThread,
} from '@/lib/grid-url';

describe('grid URL', () => {
  test('a thread link for notifications opens the grid with the thread selected', () => {
    const path = gridThreadPath('t 1');
    expect(path).toBe('/threads?thread=t+1');
    const [pathname, search] = path.split('?');
    expect(parseClientRoute(pathname).liveColumns).toBe(true);
    expect(gridThreadOf(`?${search}`)).toBe('t 1');
  });

  test('reads and writes the thread next to other parameters', () => {
    expect(gridThreadOf('?projects=a,b&thread=t1')).toBe('t1');
    expect(gridThreadOf('?projects=a')).toBeNull();
    expect(withGridThread('?projects=a', 't1')).toBe('?projects=a&thread=t1');
    expect(withGridThread('?projects=a&thread=t1', 't2')).toBe('?projects=a&thread=t2');
    expect(withGridThread('?thread=t1', null)).toBe('');
  });

  test('a selection is written to the URL', () => {
    expect(decideGridUrlSync({ selected: 't2', inUrl: 't1', lastSynced: 't1' })).toEqual({
      kind: 'write',
      threadId: 't2',
    });
    expect(decideGridUrlSync({ selected: null, inUrl: 't1', lastSynced: 't1' })).toEqual({
      kind: 'write',
      threadId: null,
    });
  });

  test('a pasted link opens its thread, even over the auto-selected first cell', () => {
    expect(decideGridUrlSync({ selected: 't0', inUrl: 't1', lastSynced: NOT_SYNCED })).toEqual({
      kind: 'open',
      threadId: 't1',
    });
    // back / forward to another thread
    expect(decideGridUrlSync({ selected: 't2', inUrl: 't1', lastSynced: 't2' })).toEqual({
      kind: 'open',
      threadId: 't1',
    });
  });

  test('closing a column does not reopen it when its URL write lands late', () => {
    // Pointer-down on t2's close button selected t2 and wrote it; the click
    // closed t2 (selection cleared) before the router showed ?thread=t2.
    const stale = { selected: null, inUrl: 't1', lastSynced: 't2', pendingWrite: 't2' };
    expect(decideGridUrlSync(stale)).toEqual({ kind: 'wait' });
    // The write lands: t2 is our own echo, not a link to open.
    expect(decideGridUrlSync({ ...stale, inUrl: 't2' })).toEqual({
      kind: 'write',
      threadId: null,
    });
  });

  test('a URL without a thread keeps the selection and gets it written', () => {
    expect(decideGridUrlSync({ selected: 't1', inUrl: null, lastSynced: 't1' })).toEqual({
      kind: 'write',
      threadId: 't1',
    });
    expect(decideGridUrlSync({ selected: 't1', inUrl: 't1', lastSynced: NOT_SYNCED })).toEqual({
      kind: 'none',
    });
  });
});
