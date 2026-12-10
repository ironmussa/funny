import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { act, renderHook } from '@testing-library/react';

import { useThreadById, useThreadsForProject } from '@/data/threads/hooks';
import { setSourceMembers } from '@/data/threads/list-meta';
import { selectRowsById, threadRowIndex } from '@/data/threads/row-index';
import { getThreadsData } from '@/data/threads/store';
import { buildThread } from '@/data/threads/testing';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

let data: ReturnType<typeof getThreadsData>;

beforeEach(() => {
  data = getThreadsData(installTestDataLayer());
});

afterEach(() => resetTestDataLayer());

describe('thread row index', () => {
  test('indexes the visible rows and rebuilds only after a change', () => {
    data.importRows([buildThread({ id: 't1' }), buildThread({ id: 't2' })]);
    const index = threadRowIndex(data);
    const first = index.getRows();
    expect([...first.keys()].sort()).toEqual(['t1', 't2']);
    expect(index.getRows()).toBe(first);

    data.upsertFresh([buildThread({ id: 't3' })]);
    expect(index.getRows()).not.toBe(first);
    expect(index.getRows().has('t3')).toBe(true);
  });

  test('a selection keeps its reference until one of its own rows changes', () => {
    data.importRows([buildThread({ id: 't1', title: 'a' }), buildThread({ id: 't2' })]);
    const index = threadRowIndex(data);
    const ids = ['t1'];
    const first = selectRowsById(index, ids);
    expect(Object.keys(first)).toEqual(['t1']);

    // Another thread changed: this list's selection is the same object.
    data.patchSynced('t2', (t) => ({ ...t, title: 'other' }));
    expect(selectRowsById(index, ids)).toBe(first);

    data.patchSynced('t1', (t) => ({ ...t, title: 'b' }));
    const second = selectRowsById(index, ids);
    expect(second).not.toBe(first);
    expect(second.t1.title).toBe('b');
  });

  test('a list hook does not re-render when a thread outside it changes', () => {
    data.importRows([
      buildThread({ id: 't1', projectId: 'p1' }),
      buildThread({ id: 't2', projectId: 'p2' }),
    ]);
    setSourceMembers(data.meta, 'project:p1', ['t1'], 1);
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useThreadsForProject('p1');
    });
    const before = renders;
    const list = result.current;

    act(() => {
      data.patchSynced('t2', (t) => ({ ...t, title: 'elsewhere' }));
    });
    expect(renders).toBe(before);
    expect(result.current).toBe(list);

    act(() => {
      data.patchSynced('t1', (t) => ({ ...t, title: 'here' }));
    });
    expect(result.current[0].title).toBe('here');
  });

  test('useThreadById follows its row, and is undefined without one', () => {
    data.importRows([buildThread({ id: 't1', title: 'a' })]);
    const { result } = renderHook(({ id }) => useThreadById(id), {
      initialProps: { id: 't1' as string | null },
    });
    expect(result.current?.title).toBe('a');

    act(() => {
      data.patchSynced('t1', (t) => ({ ...t, title: 'b' }));
    });
    expect(result.current?.title).toBe('b');

    act(() => {
      data.removeRows(['t1']);
    });
    expect(result.current).toBeUndefined();
  });
});
