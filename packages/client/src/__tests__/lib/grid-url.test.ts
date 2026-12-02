import { describe, expect, test } from 'bun:test';

import { NOT_SYNCED, decideGridUrlSync, gridThreadOf, withGridThread } from '@/lib/grid-url';

describe('grid URL', () => {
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
