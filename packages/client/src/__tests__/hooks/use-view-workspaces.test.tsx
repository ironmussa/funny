/**
 * Each composed view keeps its own workspace (openspec `composed-views`):
 * leaving it saves where it was and which docks were open, and coming back
 * from the view switcher restores them.
 */
import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { act, render, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';

mock.module('@/lib/browser-session-client', () => ({
  browserSessionClient: { open: vi.fn(), close: vi.fn(), navigate: vi.fn(), input: vi.fn() },
}));
mock.module('@/lib/browser-session-frames', () => ({ clearLatestFrame: vi.fn() }));

import {
  VIEW_SWITCH_STATE,
  switcherDestination,
  useViewWorkspaces,
} from '@/hooks/use-view-workspaces';
import { viewDef } from '@/lib/views/registry';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';
import { useUIStore } from '@/stores/ui-store';
import { useViewWorkspacesStore } from '@/stores/view-workspaces';

const navigation: { go: (to: string, viaSwitcher?: boolean) => void } = { go: () => {} };
const go = (to: string, viaSwitcher?: boolean) => navigation.go(to, viaSwitcher);

function Harness() {
  useViewWorkspaces();
  const navigate = useNavigate();
  const location = useLocation();
  useEffect(() => {
    navigation.go = (to, viaSwitcher = true) =>
      navigate(to, viaSwitcher ? { state: VIEW_SWITCH_STATE } : undefined);
  }, [navigate]);
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 5)));

function start(route: string) {
  render(
    <MemoryRouter initialEntries={[route]}>
      <Harness />
    </MemoryRouter>,
  );
}

describe('useViewWorkspaces', () => {
  beforeEach(() => {
    localStorage.clear();
    useViewWorkspacesStore.setState({ workspaces: {} });
    useBrowserPanelStore.setState({ open: false });
    useUIStore.setState({
      openPanels: {},
      testRunnerOpen: false,
      automationInboxOpen: false,
      analyticsOpen: false,
    });
  });

  // Regression: choosing a board brought back the thread open beside it.
  test('leave the factory and come back: its board, with the same docks', async () => {
    start('/scratch/t1?left=factory');
    await settle();
    act(() => useUIStore.getState().openPanel('review'));
    await settle();

    act(() => go('/scratch/t1'));
    await settle();
    act(() => useUIStore.getState().closeRightPanel());
    await settle();

    act(() => go('/factory'));
    await waitFor(() => expect(useUIStore.getState().openPanels.right).toBe('review'));
    expect(screen.getByTestId('location')).toHaveTextContent('/factory');
    expect(screen.getByTestId('location')).not.toHaveTextContent('/scratch/t1');
  });

  // The tests are a view of their own (opened from the global sidebar): the
  // view under them does not keep them.
  test('a board closes the tests, and they do not come back with the thread list', async () => {
    start('/scratch/t1');
    await settle();
    act(() => useBrowserPanelStore.setState({ open: true }));
    act(() => useUIStore.setState({ testRunnerOpen: true }));
    await settle();

    act(() => go('/scratch/t1?left=factory'));
    await waitFor(() => expect(useUIStore.getState().testRunnerOpen).toBe(false));
    expect(useBrowserPanelStore.getState().open).toBe(true);

    act(() => go('/scratch/t1'));
    await settle();
    expect(useUIStore.getState().testRunnerOpen).toBe(false);
    expect(useBrowserPanelStore.getState().open).toBe(true);
  });

  test('a link wins over the saved state', async () => {
    start('/scratch/a?left=factory');
    await settle();
    act(() => go('/scratch/a'));
    await settle();

    act(() => go('/scratch/b?left=factory', false));
    await settle();
    expect(screen.getByTestId('location')).toHaveTextContent('/scratch/b?left=factory');
  });

  test('opening a thread beside the queue is not a view change', async () => {
    start('/factory');
    await settle();
    act(() => useUIStore.getState().openPanel('comments'));
    await settle();
    act(() => go('/scratch/t1?left=factory', false));
    await settle();
    expect(useUIStore.getState().openPanels.right).toBe('comments');
    expect(useViewWorkspacesStore.getState().workspaces.factory?.location).toBe(
      '/scratch/t1?left=factory',
    );
  });

  test('?panel=tests (or its shortcut) does not open the tests in the factory', async () => {
    start('/scratch/t1?left=factory');
    await settle();
    // What syncPanelParam does for `?panel=tests`.
    act(() => useUIStore.setState({ testRunnerOpen: true }));
    await waitFor(() => expect(useUIStore.getState().testRunnerOpen).toBe(false));
  });

  // Regression: from the grid, choosing the factory landed on the thread list's
  // saved thread. The grid was a flag the switcher cleared before the router
  // moved to `/factory`, and in between the grid's URL was taken for the thread
  // list, which then restored its own location over the factory's.
  test('leaving the grid for a board opens the board', async () => {
    start('/scratch/t9');
    await settle();
    act(() => go('/threads?thread=t1'));
    await settle();
    expect(useViewWorkspacesStore.getState().workspaces.threads?.location).toBe('/scratch/t9');

    act(() => go('/factory'));
    await settle();
    expect(screen.getByTestId('location')).toHaveTextContent('/factory');
  });

  test('a view switch is one navigation: entering the view does not move it again', async () => {
    start('/factory');
    await settle();
    act(() => go('/scratch/t1'));
    await settle();
    act(() => go('/kanban'));
    await settle();

    // The switcher already chose the location; the entry keeps it.
    act(() => go('/'));
    await settle();
    expect(screen.getByTestId('location')).toHaveTextContent('/');
    expect(screen.getByTestId('location')).not.toHaveTextContent('/scratch/t1');
  });
});

describe('switcherDestination', () => {
  beforeEach(() => {
    localStorage.clear();
    useViewWorkspacesStore.setState({ workspaces: {} });
  });

  test('a view opens where it was left', () => {
    useViewWorkspacesStore.getState().save('threads', { location: '/scratch/t1', docks: [] });
    expect(switcherDestination(viewDef('threads'), '/')).toBe('/scratch/t1');
  });

  test('a board opens on its board, not on the thread that was beside it', () => {
    useViewWorkspacesStore
      .getState()
      .save('factory', { location: '/scratch/t1?left=factory', docks: [] });
    expect(switcherDestination(viewDef('factory'), '/factory')).toBe('/factory');
  });

  test('with nothing saved, the view opens at its own route', () => {
    expect(switcherDestination(viewDef('grid'), '/threads')).toBe('/threads');
  });
});
