import { afterEach, beforeEach, describe, expect, test, vi } from 'bun:test';

import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';

import { buildThreadWithMessages } from '@/data/threads/testing';
import { useRouteSync } from '@/hooks/use-route-sync';
import { useProjectStore } from '@/stores/project-store';
import { getUrlThreadId, useThreadStore } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';

function wrapperFor(route: string) {
  return ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[route]}>{children}</MemoryRouter>
  );
}

// The invariant guard (and `resolveInvariantThreadId`) were removed with the
// route-driven migration — WS routing/refresh and the display read the URL
// directly via getUrlThreadId(), so there is nothing to reconcile. What remains
// to test here is that useRouteSync mirrors the URL thread id into the store.
describe('useRouteSync — URL thread id mirror', () => {
  beforeEach(() => {
    useProjectStore.setState({ initialized: true });
    useThreadStore.setState({ selectThread: vi.fn().mockResolvedValue(undefined) });
  });
  afterEach(() => vi.restoreAllMocks());

  test('mirrors a project thread route into the store layer', () => {
    renderHook(() => useRouteSync(), { wrapper: wrapperFor('/projects/p1/threads/T123') });
    expect(getUrlThreadId()).toBe('T123');
  });

  test('mirrors a scratch thread route', () => {
    renderHook(() => useRouteSync(), { wrapper: wrapperFor('/scratch/S9') });
    expect(getUrlThreadId()).toBe('S9');
  });

  test('is null on a non-thread route', () => {
    renderHook(() => useRouteSync(), { wrapper: wrapperFor('/projects/p1') });
    expect(getUrlThreadId()).toBeNull();
  });

  test('clears thread and project selection on an external Claude route', async () => {
    const selectThread = vi.fn().mockResolvedValue(undefined);
    const selectProject = vi.fn();
    useThreadStore.setState({
      activeThread: buildThreadWithMessages({ id: 'T123' }),
      selectedThreadId: 'T123',
      selectThread,
    });
    useProjectStore.setState({
      initialized: true,
      selectedProjectId: 'p1',
      selectProject,
    });

    renderHook(() => useRouteSync(), { wrapper: wrapperFor('/external/claude/session-1') });

    expect(getUrlThreadId()).toBeNull();
    await waitFor(() => expect(selectThread).toHaveBeenCalledWith(null));
    expect(selectProject).toHaveBeenCalledWith(null);
  });

  // The docks beside a board (issues, pull requests, terminal) show the selected project.
  test.each([
    ['/factory?projects=p2', 'p2'],
    ['/kanban?projects=p2', 'p2'],
    ['/inbox?projects=p2', 'p2'],
  ])('a scoped view narrowed to one project selects it: %s', async (route, projectId) => {
    const selectProject = vi.fn();
    useProjectStore.setState({ initialized: true, selectedProjectId: 'p1', selectProject });
    renderHook(() => useRouteSync(), { wrapper: wrapperFor(route) });
    await waitFor(() => expect(selectProject).toHaveBeenCalledWith(projectId));
  });

  test.each(['/factory', '/factory?projects=p1,p2', '/inbox?projects=p1,p2'])(
    'a scoped view on none or several projects selects none: %s',
    async (route) => {
      const selectProject = vi.fn();
      useProjectStore.setState({ initialized: true, selectedProjectId: 'p1', selectProject });
      renderHook(() => useRouteSync(), { wrapper: wrapperFor(route) });
      await waitFor(() => expect(selectProject).toHaveBeenCalledWith(null));
    },
  );

  test('opens project workflow routes without leaving settings active', async () => {
    const selectProject = vi.fn();
    useProjectStore.setState({
      initialized: true,
      selectedProjectId: null,
      selectProject,
    });
    useUIStore.setState({
      settingsOpen: true,
      activeSettingsPage: 'workflows',
      analyticsOpen: true,
    });

    renderHook(() => useRouteSync(), { wrapper: wrapperFor('/projects/p1/workflows') });

    await waitFor(() => {
      expect(useUIStore.getState().settingsOpen).toBe(false);
      expect(useUIStore.getState().activeSettingsPage).toBeNull();
      expect(useUIStore.getState().analyticsOpen).toBe(false);
    });
    expect(selectProject).toHaveBeenCalledWith('p1');
  });
});
