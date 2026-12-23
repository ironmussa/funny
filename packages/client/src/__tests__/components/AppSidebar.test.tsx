/**
 * The global sidebar (openspec `composed-views`): the project, the views, the
 * preferences and the user, at the window's left edge. Its view menu opens
 * each view through its URL, telling the next view to restore itself.
 */

import { beforeEach, describe, expect, mock, test } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';
import { useLocation, useNavigate } from 'react-router-dom';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback ?? key,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

import { AppSidebar } from '@/components/app-sidebar/AppSidebar';
import { SidebarProvider } from '@/components/ui/sidebar';
import { buildProject, seedProjects } from '@/data/projects/testing';
import { useAuthStore } from '@/stores/auth-store';
import { useNavigatorStore } from '@/stores/navigator-store';
import { useProjectStore } from '@/stores/project-store';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';
import { useThreadHistoryStore } from '@/stores/thread-history-store';
import { useUIStore } from '@/stores/ui-store';
import { useWorkbenchStore } from '@/stores/workbench-store';

import { flushAsyncUpdates, renderWithProviders } from '../helpers/render';

function LocationProbe() {
  const { pathname, search, state } = useLocation();
  return (
    <>
      <span data-testid="location">{pathname + search}</span>
      <span data-testid="nav-state">{JSON.stringify(state)}</span>
    </>
  );
}

function BackButton() {
  const navigate = useNavigate();
  return (
    <button type="button" data-testid="go-back" onClick={() => navigate(-1)}>
      back
    </button>
  );
}

function renderSidebar(route: string) {
  return renderWithProviders(
    <SidebarProvider>
      <AppSidebar />
      <LocationProbe />
      <BackButton />
    </SidebarProvider>,
    { route, threadId: null },
  );
}

const view = (id: string) => screen.getByTestId(`app-sidebar-view-${id}`);
const isActive = (id: string) => view(id).getAttribute('data-active') === 'true';

// cmdk scrolls the highlighted choice into view, which the test DOM does not implement.
Element.prototype.scrollIntoView ??= () => {};

describe('AppSidebar', () => {
  beforeEach(() => {
    localStorage.setItem('sidebar_state', 'true');
    useUIStore.setState({
      openPanels: {},
      analyticsOpen: false,
      automationInboxOpen: false,
      testRunnerOpen: false,
    });
    useUIStore.getState().closeSettings();
    useThreadHistoryStore.setState({ past: [{ threadId: 't1', projectId: 'p1' }], future: [] });
    useAuthStore.setState({
      user: { id: 'u1', username: 'ana', displayName: 'Ana Ruiz', role: 'user' } as never,
    });
  });

  test('marks the active view', () => {
    renderSidebar('/projects/p1/threads/t1?left=factory');
    expect(isActive('kanban')).toBe(false);
  });

  test('the threads view has no entry of its own', () => {
    renderSidebar('/projects/p1/threads/t1');
    expect(screen.queryByTestId('app-sidebar-view-threads')).toBeNull();
  });

  for (const mode of ['factory', 'kanban', 'inbox'] as const) {
    test(`entering ${mode} opens it on its own URL`, () => {
      renderSidebar('/projects/p1/threads/t1');
      fireEvent.click(view(mode));
      expect(screen.getByTestId('location')).toHaveTextContent(`/${mode}`);
      expect(isActive(mode)).toBe(true);
    });
  }

  // Regression: the view used to be a stored mode, so going back from
  // `/factory` to a thread left the queue open beside it.
  test('back from a board shows the thread list again', () => {
    renderSidebar('/projects/p1/threads/t1');
    fireEvent.click(view('factory'));
    fireEvent.click(screen.getByTestId('go-back'));
    expect(screen.getByTestId('location')).toHaveTextContent('/projects/p1/threads/t1');
    expect(isActive('factory')).toBe(false);
  });

  test('the grid is its URL: opening it is the navigation', () => {
    renderSidebar('/projects/p1/threads/t1?left=factory');
    fireEvent.click(view('grid'));
    expect(screen.getByTestId('location')).toHaveTextContent('/threads');
    expect(isActive('grid')).toBe(true);
  });

  test('the grid is its own view, and choosing it again does nothing', () => {
    renderSidebar('/threads');
    expect(isActive('grid')).toBe(true);
    fireEvent.click(view('grid'));
    expect(screen.getByTestId('location')).toHaveTextContent('/threads');
  });

  test('analytics is listed and marked while open', () => {
    useUIStore.setState({ analyticsOpen: true });
    renderSidebar('/analytics');
    expect(isActive('analytics')).toBe(true);
  });

  test('a view switch tells the next view to restore itself', () => {
    renderSidebar('/projects/p1/threads/t1');
    fireEvent.click(view('factory'));
    expect(screen.getByTestId('nav-state')).toHaveTextContent('{"viewSwitch":true}');
  });

  test('analytics and workflows are listed with the other views; the tests are in the tool rail', () => {
    useSidebarProjectStore.getState().setProjectId('p1');
    renderSidebar('/');
    expect(screen.queryByTestId('app-sidebar-more')).toBeNull();
    expect(screen.queryByTestId('app-sidebar-view-tests')).toBeNull();
    expect(screen.getByTestId('app-sidebar-view-workflows')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('app-sidebar-view-analytics'));
    expect(screen.getByTestId('location')).toHaveTextContent('/analytics');
  });

  test('places inbox, analytics, artifacts, code tours, and activity in the bottom group', () => {
    useSidebarProjectStore.getState().setProjectId('p1');
    renderSidebar('/');
    const primary = screen.getByTestId('app-sidebar-primary-group');
    const secondary = screen.getByTestId('app-sidebar-secondary-group');

    expect(secondary.className).toContain('mt-auto');

    for (const id of ['grid', 'kanban', 'factory', 'workflows']) {
      expect(primary).toContainElement(view(id));
    }
    for (const id of ['inbox', 'analytics', 'artifacts', 'code-tours']) {
      expect(secondary).toContainElement(view(id));
    }
    expect(secondary).toContainElement(screen.getByTestId('sidebar-activity'));
  });

  test('folded to icons, the views and the activity panel stay reachable', async () => {
    localStorage.setItem('sidebar_state', 'false');
    renderSidebar('/');
    fireEvent.click(screen.getByTestId('sidebar-activity'));
    await flushAsyncUpdates();
    expect(screen.getByTestId('activity-panel')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('app-sidebar-view-analytics'));
    expect(screen.getByTestId('location')).toHaveTextContent('/analytics');
  });

  test('opens the preferences from the user menu', async () => {
    renderSidebar('/');
    expect(screen.queryByTestId('app-sidebar-preferences')).toBeNull();
    fireEvent.click(screen.getByTestId('app-sidebar-user-menu'));
    await flushAsyncUpdates();
    // One way in: every settings page, GitHub included, is in that dialog.
    expect(screen.getAllByRole('menuitem').map((item) => item.dataset.testid)).toEqual([
      'app-sidebar-preferences',
      'app-sidebar-user-shortcuts',
      'app-sidebar-logout',
    ]);
    fireEvent.click(screen.getByTestId('app-sidebar-preferences'));
    // A dialog over the current view: the URL does not change.
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/);
    expect(useUIStore.getState().generalSettingsOpen).toBe(true);
    expect(useUIStore.getState().activePreferencesPage).toBe('general');
    expect(screen.getByTestId('app-sidebar-user-menu')).toHaveTextContent('Ana Ruiz');
  });

  test('Ctrl+B collapses it to icons and expands it again', async () => {
    renderSidebar('/');
    const sidebar = () => document.querySelector('[data-state]');
    expect(sidebar()?.getAttribute('data-state')).toBe('expanded');
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
    expect(sidebar()?.getAttribute('data-state')).toBe('collapsed');
    expect(localStorage.getItem('sidebar_state')).toBe('false');
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
    expect(sidebar()?.getAttribute('data-state')).toBe('expanded');
  });

  describe('project settings', () => {
    beforeEach(() => {
      seedProjects([
        buildProject({ id: 'p1', name: 'Alpha' }),
        buildProject({ id: 'p2', name: 'Beta' }),
      ]);
      useSidebarProjectStore.getState().setProjectId(null);
      useSidebarProjectStore.getState().setScratchPicked(false);
    });

    test("picks no project: it lists the projects and opens the chosen one's settings", async () => {
      useSidebarProjectStore.getState().setProjectIds(['p1']);
      renderSidebar('/kanban?projects=p1');
      expect(screen.queryByTestId('app-sidebar-project-switcher')).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId('app-sidebar-project-settings'));
      await flushAsyncUpdates();
      fireEvent.click(screen.getByTestId('app-sidebar-project-settings-p2'));
      expect(screen.getByTestId('location')).toHaveTextContent('/kanban');
      expect(useUIStore.getState().settingsOpen).toBe(true);
      expect(useUIStore.getState().activeSettingsPage).toBe('general');
      expect(useProjectStore.getState().selectedProjectId).toBe('p2');
      // Opening settings never changes what the views show.
      expect(useSidebarProjectStore.getState().projectIds).toEqual(['p1']);
    });

    test('workflows need exactly one picked project', () => {
      useSidebarProjectStore.getState().setProjectIds(['p1', 'p2']);
      renderSidebar('/');
      expect(screen.queryByTestId('app-sidebar-view-workflows')).not.toBeInTheDocument();
    });

    test('workflows are offered only with a project picked', () => {
      renderSidebar('/');
      expect(screen.queryByTestId('app-sidebar-view-workflows')).not.toBeInTheDocument();
    });
  });

  describe('pane toggles', () => {
    test('the left button hides and shows the left pane, and is remembered', () => {
      useNavigatorStore.getState().setHidden(false);
      renderSidebar('/');
      const left = screen.getByTestId('navigator-toggle');
      expect(left).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(left);
      expect(useNavigatorStore.getState().hidden).toBe(true);
      expect(localStorage.getItem('funny:navigator-hidden')).toBe('true');
      fireEvent.click(left);
      expect(useNavigatorStore.getState().hidden).toBe(false);
    });

    test('the right button shows whether the workbench is shown', () => {
      useWorkbenchStore.setState({ enabled: true, shown: true });
      renderSidebar('/');
      const right = screen.getByTestId('workbench-toggle');
      expect(right).toBeEnabled();
      expect(right).toHaveAttribute('aria-pressed', 'true');
      expect(right).toHaveAttribute('aria-label', 'Hide tools');
    });

    test('a single view disables the right button', () => {
      useWorkbenchStore.setState({ enabled: true, shown: false });
      useUIStore.setState({ analyticsOpen: true });
      renderSidebar('/analytics');
      expect(screen.getByTestId('workbench-toggle')).toBeDisabled();
    });
  });
});
