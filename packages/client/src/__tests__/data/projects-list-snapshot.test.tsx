import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import { act, renderHook } from '@testing-library/react';

import { useProjectById, useProjects } from '@/data/projects/hooks';
import { getProjectsData } from '@/data/projects/store';
import { buildProject, seedProjects } from '@/data/projects/testing';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

beforeEach(() => void installTestDataLayer());
afterEach(() => resetTestDataLayer());

const project = (id: string, sortOrder: number) => buildProject({ id, name: id, sortOrder });

describe("the session's projects", () => {
  // Regression: every reader ran a live query of its own, compiled again each
  // time the grid came back on screen.
  test('any number of readers share one subscription and one list', () => {
    const subscribe = spyOn(getProjectsData().collection, 'subscribeChanges');
    const first = renderHook(() => useProjects());
    const second = renderHook(() => useProjects());
    renderHook(() => useProjectById('p1'));
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(second.result.current).toBe(first.result.current);
  });

  test('a change reaches the list, sorted, and the project it changed', () => {
    seedProjects([project('p1', 1), project('p2', 2)]);
    const list = renderHook(() => useProjects());
    const one = renderHook(() => useProjectById('p1'));
    const other = renderHook(() => useProjectById('p2'));
    const untouched = other.result.current;

    act(() => void getProjectsData().patch('p1', (p) => ({ ...p, name: 'renamed', sortOrder: 3 })));
    expect(list.result.current.map((p) => p.id)).toEqual(['p2', 'p1']);
    expect(one.result.current?.name).toBe('renamed');
    expect(other.result.current).toBe(untouched);

    act(() => getProjectsData().remove(['p1']));
    expect(one.result.current).toBeUndefined();
  });
});
