import { beforeEach, describe, expect, test } from 'bun:test';

import { MAX_UI_STATE_VALUE_LENGTH } from '@funny/shared/contracts/ui-state';

import {
  diffEntries,
  entriesFromResponse,
  hydrationWrites,
  patchedKeys,
  readSyncedEntries,
} from '@/stores/ui-state-sync';

describe('ui state sync', () => {
  beforeEach(() => localStorage.clear());

  test('reads only the synced keys of the browser storage', () => {
    localStorage.setItem('funny:grid-cols:v1', '3');
    localStorage.setItem('dockview.layout.v9', '{"grid":{}}');
    localStorage.setItem('sidebar_state', 'false');
    // Device state stays in the browser.
    localStorage.setItem('funny:contextUsage:t1', '{}');
    localStorage.setItem('funny-terminal-store', '{}');
    localStorage.setItem('funny_last_route', '/x');

    expect(readSyncedEntries(localStorage)).toEqual({
      'funny:grid-cols:v1': '3',
      'dockview.layout.v9': '{"grid":{}}',
      sidebar_state: 'false',
    });
  });

  test('diff sends changed and new keys, removes dropped ones, and is null when equal', () => {
    const confirmed = { 'funny:grid-cols:v1': '2', sidebar_width: '240', sidebar_state: 'true' };
    expect(diffEntries(confirmed, { ...confirmed })).toBeNull();
    expect(
      diffEntries(confirmed, {
        'funny:grid-cols:v1': '3',
        sidebar_width: '240',
        'funny:grid-rows:v1': '1',
      }),
    ).toEqual({
      set: { 'funny:grid-cols:v1': '3', 'funny:grid-rows:v1': '1' },
      remove: ['sidebar_state'],
    });
  });

  test('a value too long for the server is not sent, and its key is not removed', () => {
    const huge = 'x'.repeat(MAX_UI_STATE_VALUE_LENGTH + 1);
    expect(diffEntries({ 'dockview.layout.v9': '{}' }, { 'dockview.layout.v9': huge })).toBeNull();
  });

  test('hydration writes the server values this browser lacks or holds differently', () => {
    expect(
      hydrationWrites(
        { 'funny:grid-cols:v1': '2', sidebar_width: '300', 'funny:sidebar-scratch': '1' },
        { 'funny:grid-cols:v1': '4', sidebar_width: '300', 'funny:grid-cells:v1': '{"0":"t1"}' },
      ),
    ).toEqual({ 'funny:grid-cols:v1': '4', 'funny:grid-cells:v1': '{"0":"t1"}' });
  });

  test('hydration ignores keys the server should not have sent', () => {
    expect(hydrationWrites({}, { funny_last_route: '/x' })).toEqual({});
  });

  test('names each key a patch sets or removes', () => {
    expect(patchedKeys({ set: { sidebar_width: '300' }, remove: ['dockview.layout.v9'] })).toEqual([
      { key: 'sidebar_width', op: 'set' },
      { key: 'dockview.layout.v9', op: 'remove' },
    ]);
  });

  test('reads the entries out of a tRPC response body', () => {
    expect(
      entriesFromResponse({ result: { data: { entries: { sidebar_width: '300' } } } }),
    ).toEqual({ sidebar_width: '300' });
    expect(
      entriesFromResponse({ result: { data: { entries: { sidebar_width: 300 } } } }),
    ).toBeNull();
    expect(entriesFromResponse({ error: { message: 'UNAUTHORIZED' } })).toBeNull();
    expect(entriesFromResponse(null)).toBeNull();
  });
});
