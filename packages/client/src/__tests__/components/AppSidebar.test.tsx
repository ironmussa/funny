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
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';
import { useThreadHistoryStore } from '@/stores/thread-history-store';
import { useUIStore } from '@/stores/ui-store';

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

const MORE_VIEWS = ['analytics', 'workflows'];
/** A view's entry; one under More opens that sub menu first. */
const view = (id: string) => {
  const testId = `app-sidebar-view-${id}`;
  if (MORE_VIEWS.includes(id) && !screen.queryByTestId(testId)) {
    fireEvent.click(screen.getByTestId('app-sidebar-more'));
  }
  return screen.getByTestId(testId);
};
const isActive = (id: string) => view(id).getAttribute('data-active') === 'true';

// cmdk scrolls the highlighted choice into view, which the test DOM does not implement.
Element.prototype.scrollIntoView ??= () => {};

describe('AppSidebar', () => {
  beforeEach(() => {
    document.cookie = 'sidebar_state=true; path=/';
    useUIStore.setState({
      openPanels: {},
      liveColumnsOpen: false,
      analyticsOpen: false,
      automationInboxOpen: false,
      testRunnerOpen: false,
    });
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

  test('opening the grid sets its flag in the same click as its URL', () => {
    renderSidebar('/projects/p1/threads/t1?left=factory');
    fireEvent.click(view('grid'));
    expect(screen.getByTestId('location')).toHaveTextContent('/threads');
    expect(useUIStore.getState().liveColumnsOpen).toBe(true);
  });

  test('the grid is its own view, and choosing it again does nothing', () => {
    useUIStore.setState({ liveColumnsOpen: true });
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

  test('analytics and workflows are a sub menu under More; the tests are in the tool rail', async () => {
    useSidebarProjectStore.getState().setProjectId('p1');
    renderSidebar('/');
    expect(screen.queryByTestId('app-sidebar-view-analytics')).toBeNull();
    fireEvent.click(screen.getByTestId('app-sidebar-more'));
    await flushAsyncUpdates();
    expect(screen.queryByTestId('app-sidebar-view-tests')).toBeNull();
    expect(screen.getByTestId('app-sidebar-view-workflows')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('app-sidebar-view-analytics'));
    expect(screen.getByTestId('location')).toHaveTextContent('/analytics');
    // Open while one of its views is shown.
    expect(screen.getByTestId('app-sidebar-more')).toHaveAttribute('aria-expanded', 'true');
  });

  test('folded to icons, More opens its views beside the sidebar', async () => {
    document.cookie = 'sidebar_state=false; path=/';
    renderSidebar('/');
    fireEvent.click(screen.getByTestId('app-sidebar-more'));
    await flushAsyncUpdates();
    fireEvent.click(screen.getByTestId('app-sidebar-view-analytics'));
    expect(screen.getByTestId('location')).toHaveTextContent('/analytics');
  });

  test('opens the preferences from the user menu', async () => {
    renderSidebar('/');
    expect(screen.queryByTestId('app-sidebar-preferences')).toBeNull();
    fireEvent.click(screen.getByTestId('app-sidebar-user-menu'));
    await flushAsyncUpdates();
    fireEvent.click(screen.getByTestId('app-sidebar-preferences'));
    expect(screen.getByTestId('location')).toHaveTextContent('/preferences/general');
    expect(screen.getByTestId('app-sidebar-user-menu')).toHaveTextContent('Ana Ruiz');
  });

  test('Ctrl+B collapses it to icons and expands it again', async () => {
    renderSidebar('/');
    const sidebar = () => document.querySelector('[data-state]');
    expect(sidebar()?.getAttribute('data-state')).toBe('expanded');
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
    expect(sidebar()?.getAttribute('data-state')).toBe('collapsed');
    expect(document.cookie).toContain('sidebar_state=false');
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
    expect(sidebar()?.getAttribute('data-state')).toBe('expanded');
  });

  describe('project selector', () => {
    beforeEach(() => {
      seedProjects([
        buildProject({ id: 'p1', name: 'Alpha' }),
        buildProject({ id: 'p2', name: 'Beta' }),
      ]);
      useSidebarProjectStore.getState().setProjectId(null);
      useSidebarProjectStore.getState().setScratchPicked(false);
    });

    const openMenu = async () => {
      fireEvent.click(screen.getByTestId('app-sidebar-project-switcher'));
      await flushAsyncUpdates();
    };

    test('a board view moves to the picked project, and all projects is a choice', async () => {
      renderSidebar('/kanban');
      expect(screen.getByTestId('app-sidebar-project-switcher')).toHaveTextContent('All projects');
      await openMenu();
      fireEvent.click(screen.getByTestId('app-sidebar-project-item-p2'));
      expect(screen.getByTestId('location')).toHaveTextContent('/kanban?projects=p2');
      expect(useSidebarProjectStore.getState().projectId).toBe('p2');
    });

    test('a click picks that project alone and closes the selector', async () => {
      useSidebarProjectStore.getState().setProjectIds(['p1']);
      useSidebarProjectStore.getState().setScratchPicked(true);
      renderSidebar('/kanban?projects=p1');
      await openMenu();
      fireEvent.click(screen.getByTestId('app-sidebar-project-item-p2'));
      expect(screen.getByTestId('location')).toHaveTextContent('/kanban?projects=p2');
      expect(useSidebarProjectStore.getState().projectIds).toEqual(['p2']);
      expect(useSidebarProjectStore.getState().scratchPicked).toBe(false);
      expect(screen.getByTestId('app-sidebar-project-switcher')).toHaveAttribute(
        'aria-expanded',
        'false',
      );
    });

    test('several projects are picked with Shift, and the board shows them all', async () => {
      renderSidebar('/kanban');
      await openMenu();
      fireEvent.click(screen.getByTestId('app-sidebar-project-item-p1'), { shiftKey: true });
      fireEvent.click(screen.getByTestId('app-sidebar-project-item-p2'), { shiftKey: true });
      expect(screen.getByTestId('location')).toHaveTextContent('/kanban?projects=p1%2Cp2');
      expect(useSidebarProjectStore.getState().projectIds).toEqual(['p1', 'p2']);
      // Several: a count, not one project's name (the test i18n does not fill the number in).
      expect(screen.getByTestId('app-sidebar-project-switcher')).toHaveTextContent('projects');
      expect(screen.getByTestId('app-sidebar-project-switcher')).not.toHaveTextContent('Alpha');
      // Shift-picking one again takes it out.
      fireEvent.click(screen.getByTestId('app-sidebar-project-item-p1'), { shiftKey: true });
      expect(screen.getByTestId('location')).toHaveTextContent('/kanban?projects=p2');
      expect(screen.getByTestId('app-sidebar-project-switcher')).toHaveTextContent('Beta');
    });

    test('all projects clears the pick', async () => {
      useSidebarProjectStore.getState().setProjectIds(['p1', 'p2']);
      renderSidebar('/kanban?projects=p1,p2');
      await openMenu();
      fireEvent.click(screen.getByTestId('app-sidebar-project-all'));
      expect(screen.getByTestId('location').textContent).toBe('/kanban');
      expect(useSidebarProjectStore.getState().projectIds).toEqual([]);
    });

    test('the scratch pads are the last choice, and all projects clears them', async () => {
      renderSidebar('/kanban');
      await openMenu();
      const items = screen.getAllByRole('option');
      const scratch = screen.getByTestId('app-sidebar-project-scratch');
      // After every project, before adding one.
      expect(items.indexOf(scratch)).toBe(
        items.indexOf(screen.getByTestId('app-sidebar-project-item-p2')) + 1,
      );
      fireEvent.click(scratch, { shiftKey: true });
      expect(useSidebarProjectStore.getState().scratchPicked).toBe(true);
      expect(scratch).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByTestId('app-sidebar-project-switcher')).toHaveTextContent('Quick Chats');
      fireEvent.click(screen.getByTestId('app-sidebar-project-all'));
      expect(useSidebarProjectStore.getState().scratchPicked).toBe(false);
    });

    test('the search narrows the projects offered', async () => {
      renderSidebar('/kanban');
      await openMenu();
      fireEvent.change(screen.getByTestId('app-sidebar-project-search'), {
        target: { value: 'bet' },
      });
      expect(screen.queryByTestId('app-sidebar-project-item-p1')).not.toBeInTheDocument();
      expect(screen.getByTestId('app-sidebar-project-item-p2')).toBeInTheDocument();
    });

    test("picking on a project's own page is a filter: the page stays and shows the pick", async () => {
      useSidebarProjectStore.getState().setProjectId('p1');
      renderSidebar('/projects/p1/threads/t1');
      await openMenu();
      fireEvent.click(screen.getByTestId('app-sidebar-project-item-p2'), { shiftKey: true });
      expect(screen.getByTestId('location').textContent).toBe(
        '/projects/p1/threads/t1?projects=p1%2Cp2',
      );
      expect(useSidebarProjectStore.getState().projectIds).toEqual(['p1', 'p2']);
    });

    test('a pick that leaves out the open thread closes it, back to the board', async () => {
      useSidebarProjectStore.getState().setProjectId('p1');
      renderSidebar('/projects/p1/threads/t1?left=factory&panel=review');
      await openMenu();
      fireEvent.click(screen.getByTestId('app-sidebar-project-item-p2'));
      expect(screen.getByTestId('location').textContent).toBe('/factory?projects=p2');
      expect(useSidebarProjectStore.getState().projectIds).toEqual(['p2']);
    });

    test('workflows need exactly one picked project', () => {
      useSidebarProjectStore.getState().setProjectIds(['p1', 'p2']);
      renderSidebar('/');
      expect(screen.queryByTestId('app-sidebar-view-workflows')).not.toBeInTheDocument();
    });

    test("each project's settings open from its icon, without picking it", async () => {
      useSidebarProjectStore.getState().setProjectId('p1');
      renderSidebar('/');
      await openMenu();
      fireEvent.click(screen.getByTestId('app-sidebar-project-settings-p2'));
      expect(screen.getByTestId('location')).toHaveTextContent('/projects/p2/settings/general');
      expect(useSidebarProjectStore.getState().projectIds).toEqual(['p1']);
    });

    test('workflows are offered only with a project picked', () => {
      renderSidebar('/');
      expect(screen.queryByTestId('app-sidebar-view-workflows')).not.toBeInTheDocument();
    });
  });
});
