import { afterEach, beforeEach, describe, expect, spyOn, test, vi } from 'bun:test';

import { renderHook, waitFor } from '@testing-library/react';
import { errAsync } from 'neverthrow';
import type { ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';

import { buildThreadWithMessages } from '@/data/threads/testing';
import { useRouteSync } from '@/hooks/use-route-sync';
import { api } from '@/lib/api';
import { gitApi } from '@/lib/api/git';
import { projectsApi } from '@/lib/api/projects';
import { threadsApi } from '@/lib/api/threads';
import { focusedThreadId } from '@/lib/thread-focus';
import { useProjectStore } from '@/stores/project-store';
import { useThreadStore } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';

import { flushAsyncUpdates } from '../helpers/render';

// Selecting a project loads its threads, branches and git status; none of that
// is under test here, so keep it off the network.
const apiSpies: Array<{ mockRestore: () => void }> = [];
function stubProjectLoads() {
  const unreachable = () =>
    errAsync({ type: 'INTERNAL', message: 'not reachable in tests' } as never);
  apiSpies.push(
    spyOn(api, 'listThreads').mockImplementation(unreachable),
    spyOn(api, 'listBranches').mockImplementation(unreachable),
    spyOn(api, 'getGitStatuses').mockImplementation(unreachable),
    spyOn(threadsApi, 'listThreads').mockImplementation(unreachable),
    spyOn(projectsApi, 'listBranches').mockImplementation(unreachable),
    spyOn(gitApi, 'getGitStatuses').mockImplementation(unreachable),
  );
}
function restoreProjectLoads() {
  for (const spy of apiSpies.splice(0)) spy.mockRestore();
}

function wrapperFor(route: string) {
  return ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[route]}>{children}</MemoryRouter>
  );
}

// The invariant guard (and `resolveInvariantThreadId`) were removed with the
// route-driven migration — WS routing/refresh and the display read the URL
// directly via focusedThreadId(), so there is nothing to reconcile. What remains
// to test here is that useRouteSync mirrors the URL thread id into the store.
describe('useRouteSync — URL thread id mirror', () => {
  beforeEach(() => {
    useProjectStore.setState({ initialized: true });
    useThreadStore.setState({ selectThread: vi.fn().mockResolvedValue(undefined) });
    stubProjectLoads();
  });
  afterEach(async () => {
    // Let the loads the render started reach the stubs before they are removed.
    await flushAsyncUpdates();
    restoreProjectLoads();
    vi.restoreAllMocks();
  });

  test('mirrors a project thread route into the store layer', () => {
    renderHook(() => useRouteSync(), { wrapper: wrapperFor('/projects/p1/threads/T123') });
    expect(focusedThreadId()).toBe('T123');
  });

  test('mirrors a scratch thread route', () => {
    renderHook(() => useRouteSync(), { wrapper: wrapperFor('/scratch/S9') });
    expect(focusedThreadId()).toBe('S9');
  });

  test('is null on a non-thread route', () => {
    renderHook(() => useRouteSync(), { wrapper: wrapperFor('/projects/p1') });
    expect(focusedThreadId()).toBeNull();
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

    expect(focusedThreadId()).toBeNull();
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

// Settings and Preferences are a dialog over the current view: an old settings
// URL opens the dialog and leaves for the page that goes under it.
describe('useRouteSync — settings URLs open the settings dialog', () => {
  beforeEach(() => {
    useProjectStore.setState({ initialized: true, selectProject: vi.fn() });
    useUIStore.getState().closeSettings();
    localStorage.clear();
    stubProjectLoads();
  });
  afterEach(async () => {
    await flushAsyncUpdates();
    restoreProjectLoads();
    vi.restoreAllMocks();
  });

  const syncAndRead = (route: string) =>
    renderHook(
      () => {
        useRouteSync();
        return useLocation().pathname;
      },
      { wrapper: wrapperFor(route) },
    );

  test('a Preferences URL opens the dialog over the last visited page', async () => {
    localStorage.setItem('funny_last_route', '/projects/p1/threads/t1');
    const { result } = syncAndRead('/preferences/github');
    await waitFor(() => expect(result.current).toBe('/projects/p1/threads/t1'));
    expect(useUIStore.getState().generalSettingsOpen).toBe(true);
    expect(useUIStore.getState().activePreferencesPage).toBe('github');
  });

  test('the former GitHub App page opens the GitHub page', async () => {
    syncAndRead('/preferences/github-app');
    await waitFor(() => expect(useUIStore.getState().activePreferencesPage).toBe('github'));
  });

  test("a project settings URL opens the dialog over that project's page", async () => {
    const { result } = syncAndRead('/projects/p1/settings/automations');
    await waitFor(() => expect(result.current).toBe('/projects/p1'));
    expect(useUIStore.getState().settingsOpen).toBe(true);
    expect(useUIStore.getState().activeSettingsPage).toBe('automations');
  });
});
