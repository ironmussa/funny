import { afterEach, describe, expect, test } from 'bun:test';

import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';

import { buildThreadWithMessages } from '@/data/threads/testing';
import { useFocusedThreadId } from '@/hooks/use-focused-thread-id';
import { useRouteSync } from '@/hooks/use-route-sync';
import { focusedThreadId, visibleThreadIds } from '@/lib/thread-focus';
import { useThreadStore } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';

function at(route: string) {
  return ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[route]}>{children}</MemoryRouter>
  );
}

/** A grid of three columns; `t-far` is scrolled out of view. */
function mountGrid() {
  const grid = document.createElement('div');
  grid.innerHTML = `
    <div data-grid-column><div data-grid-thread="t-near"></div></div>
    <div data-grid-column><div data-grid-thread="t-grid"></div></div>
    <div data-grid-column data-offscreen><div data-grid-thread="t-far"></div></div>`;
  document.body.append(grid);
}

/** The focus as React and as the rest of the code see it, on one page. */
function focusAt(route: string) {
  const { result, unmount } = renderHook(
    () => {
      useRouteSync();
      return useFocusedThreadId();
    },
    { wrapper: at(route) },
  );
  const seen = { react: result.current, outside: focusedThreadId(), visible: visibleThreadIds() };
  unmount();
  return seen;
}

afterEach(() => {
  document.body.innerHTML = '';
  act(() => {
    useUIStore.setState({ gridSelectedThreadId: null });
    useThreadStore.setState({ selectedThreadId: null, activeThread: null, threadDataById: {} });
  });
});

describe('the focused and visible threads of each view', () => {
  // Every case runs with a last visited thread and a grid selection left behind.
  const cases: { view: string; route: string; focused: string | null; visible: string[] }[] = [
    {
      view: 'the grid',
      route: '/threads',
      focused: 't-grid',
      // The focused one first.
      visible: ['t-grid', 't-near'],
    },
    {
      view: 'a thread of a project',
      route: '/projects/p1/threads/t-url',
      focused: 't-url',
      visible: ['t-url'],
    },
    { view: 'a scratch thread', route: '/scratch/t-url', focused: 't-url', visible: ['t-url'] },
    {
      view: 'a thread in a popup over the kanban',
      route: '/projects/p1/threads/t-url?left=kanban',
      focused: 't-url',
      visible: ['t-url'],
    },
    { view: 'the kanban', route: '/kanban', focused: null, visible: [] },
    { view: 'the factory', route: '/factory', focused: null, visible: [] },
    { view: 'the inbox', route: '/inbox', focused: null, visible: [] },
    { view: 'analytics', route: '/analytics', focused: null, visible: [] },
    { view: 'a project with no thread', route: '/projects/p1', focused: null, visible: [] },
  ];

  for (const { view, route, focused, visible } of cases) {
    test(view, () => {
      mountGrid();
      useUIStore.setState({ gridSelectedThreadId: 't-grid' });
      const last = buildThreadWithMessages({ id: 't-last' });
      useThreadStore.setState({
        selectedThreadId: 't-last',
        activeThread: last,
        threadDataById: { 't-last': last },
      });
      expect(focusAt(route)).toEqual({ react: focused, outside: focused, visible });
    });
  }

  test('a grid with no selected column has no focused thread', () => {
    mountGrid();
    expect(focusAt('/threads')).toEqual({
      react: null,
      outside: null,
      visible: ['t-near', 't-grid'],
    });
  });

  test('follows the grid selection as it changes', () => {
    const { result } = renderHook(() => useFocusedThreadId(), { wrapper: at('/threads') });
    expect(result.current).toBeNull();
    act(() => useUIStore.getState().setGridSelectedThreadId('grid-2'));
    expect(result.current).toBe('grid-2');
  });
});
