/**
 * `useThreadRowField`: a reader of one field of a thread row re-renders when
 * that field changes, not on every patch of the row. The commit graph reads
 * the thread's project this way; with the whole row it re-rendered (100-400 ms)
 * on every status, cost or message patch.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { act, renderHook } from '@testing-library/react';

import { useThreadRowField } from '@/data/threads/hooks';
import { buildThread, seedProjectThreads } from '@/data/threads/testing';
import { patchThreadRow } from '@/stores/thread-row-writes';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

beforeEach(() => {
  installTestDataLayer();
  seedProjectThreads({ p1: [buildThread({ id: 't1', projectId: 'p1', status: 'idle' })] });
});
afterEach(() => resetTestDataLayer());

describe('useThreadRowField', () => {
  test('a patch of another field does not re-render the reader', () => {
    let renders = 0;
    const { result } = renderHook(() => {
      renders++;
      return useThreadRowField('t1', (t) => t?.projectId);
    });
    expect(result.current).toBe('p1');
    const before = renders;

    act(() => {
      patchThreadRow('t1', (t) => ({ ...t, status: 'running', cost: 1.5 }));
    });
    expect(renders).toBe(before);

    act(() => {
      patchThreadRow('t1', (t) => ({ ...t, projectId: 'p2' }));
    });
    expect(result.current).toBe('p2');
    expect(renders).toBe(before + 1);
  });

  test('a missing thread reads undefined', () => {
    const { result } = renderHook(() => useThreadRowField('nope', (t) => t?.projectId));
    expect(result.current).toBeUndefined();
  });
});
