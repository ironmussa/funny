import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import { act, renderHook } from '@testing-library/react';

import { useThreadJobsById } from '@/data/background/hooks';
import { applyJobEvent } from '@/data/background/loaders';
import { getJobsData } from '@/data/background/store';

import { buildJob } from '../helpers/builders-lib';
import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

beforeEach(() => void installTestDataLayer());
afterEach(() => resetTestDataLayer());

const job = (id: string, threadId: string, status: 'running' | 'exited' = 'running') =>
  buildJob({ id, threadId, status });

describe("a thread's jobs", () => {
  // Regression: each row ran its own live query, compiled and filled again for
  // every card the kanban showed.
  test('any number of rows share one subscription to the collection', () => {
    const subscribe = spyOn(getJobsData().collection, 'subscribeChanges');
    renderHook(() => {
      useThreadJobsById('t1');
      useThreadJobsById('t2');
      useThreadJobsById('t3');
    });
    renderHook(() => useThreadJobsById('t4'));
    expect(subscribe).toHaveBeenCalledTimes(1);
  });

  test('a row renders again only for its own thread', () => {
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useThreadJobsById('t1');
    });
    act(() => applyJobEvent(job('j1', 't1')));
    const shown = result.current;
    expect(Object.keys(shown)).toEqual(['j1']);
    const before = renders;

    act(() => applyJobEvent(job('j2', 't2')));
    expect(renders).toBe(before);
    expect(result.current).toBe(shown);

    act(() => applyJobEvent(job('j1', 't1', 'exited')));
    expect(result.current.j1?.status).toBe('exited');
  });

  test('a removed job leaves its thread', () => {
    const { result } = renderHook(() => useThreadJobsById('t1'));
    act(() => applyJobEvent(job('j1', 't1')));
    act(() => getJobsData().remove(['j1']));
    expect(result.current).toEqual({});
  });
});
