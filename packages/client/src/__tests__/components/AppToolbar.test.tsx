/**
 * The global sidebar (openspec `composed-views`): the project, the views, the
 * preferences and the user, at the window's left edge. Its view menu opens
 * each view through its URL, telling the next view to restore itself.
 */

import { beforeEach, describe, expect, mock, test } from 'bun:test';

import { act, fireEvent, screen, within } from '@testing-library/react';
import { useLocation, useNavigate } from 'react-router-dom';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: mockT,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

import { AppToolbar } from '@/components/app-toolbar/AppToolbar';
import { useNewThreadAction } from '@/components/app-toolbar/new-thread-action';
import { TooltipProvider } from '@/components/ui/tooltip';
import { seedAutomations } from '@/data/automations/testing';
import { buildProject, seedProjects } from '@/data/projects/testing';
import { buildWorkflowApproval, seedWorkflowApprovals } from '@/data/workflow-runs/testing';
import { useAuthStore } from '@/stores/auth-store';
import { useProjectStore } from '@/stores/project-store';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';
import { useThreadHistoryStore } from '@/stores/thread-history-store';
import { useUIStore } from '@/stores/ui-store';

import { mockT } from '../helpers/mock-i18n';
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

function renderToolbar(route: string) {
  return renderWithProviders(
    <TooltipProvider>
      <AppToolbar />
      <LocationProbe />
      <BackButton />
    </TooltipProvider>,
    { route, threadId: null },
  );
}

const view = (id: string) => screen.getByTestId(`app-sidebar-view-${id}`);
const openMore = async () => {
  fireEvent.click(screen.getByTestId('app-sidebar-more'));
  await flushAsyncUpdates();
};
/** An inbox item of a finished run that waits for triage. */
const pendingInboxItem = {
  automation: { id: 'a1', name: 'Nightly', projectId: 'p1' },
  run: {
    id: 'r1',
    automationId: 'a1',
    threadId: 't1',
    status: 'completed',
    triageStatus: 'pending',
    startedAt: '2026-12-23T00:00:00.000Z',
  },
  thread: { id: 't1', title: 'Nightly run' },
} as never;
const isActive = (id: string) => view(id).getAttribute('aria-current') === 'page';

// cmdk scrolls the highlighted choice into view, which the test DOM does not implement.
Element.prototype.scrollIntoView ??= () => {};

describe('AppToolbar', () => {
  beforeEach(() => {
    useUIStore.setState({
      openPanels: {},
      analyticsOpen: false,
      automationInboxOpen: false,
      testRunnerOpen: false,
    });
    useUIStore.getState().closeSettings();
    seedAutomations({});
    useThreadHistoryStore.setState({ past: [{ threadId: 't1', projectId: 'p1' }], future: [] });
    useAuthStore.setState({
      user: { id: 'u1', username: 'ana', displayName: 'Ana Ruiz', role: 'user' } as never,
    });
  });

  test('marks the active view', () => {
    renderToolbar('/projects/p1/threads/t1?left=factory');
    expect(isActive('kanban')).toBe(false);
  });

  test('its buttons rest in the muted gray of the headers; the user keeps the full color', () => {
    renderToolbar('/projects/p1/threads/t1');
    for (const id of ['app-sidebar-view-kanban', 'sidebar-activity', 'app-sidebar-more']) {
      expect(screen.getByTestId(id)).toHaveClass('text-muted-foreground');
    }
    expect(screen.getByTestId('app-sidebar-user-menu')).not.toHaveClass('text-muted-foreground');
  });

  test('the focus ring of the user button is round, like its avatar', () => {
    renderToolbar('/');
    const user = screen.getByTestId('app-sidebar-user-menu');
    expect(user).toHaveClass('rounded-full', 'focus-ring-outset');
    expect(user).not.toHaveClass('rounded-md');
  });

  test('the threads view has no entry of its own', () => {
    renderToolbar('/projects/p1/threads/t1');
    expect(screen.queryByTestId('app-sidebar-view-threads')).toBeNull();
  });

  for (const mode of ['factory', 'kanban', 'inbox'] as const) {
    test(`entering ${mode} opens it on its own URL`, () => {
      renderToolbar('/projects/p1/threads/t1');
      fireEvent.click(view(mode));
      expect(screen.getByTestId('location')).toHaveTextContent(`/${mode}`);
      expect(isActive(mode)).toBe(true);
    });
  }

  // Regression: the view used to be a stored mode, so going back from
  // `/factory` to a thread left the queue open beside it.
  test('back from a board shows the thread list again', () => {
    renderToolbar('/projects/p1/threads/t1');
    fireEvent.click(view('factory'));
    fireEvent.click(screen.getByTestId('go-back'));
    expect(screen.getByTestId('location')).toHaveTextContent('/projects/p1/threads/t1');
    expect(isActive('factory')).toBe(false);
  });

  test('the grid is its URL: opening it is the navigation', () => {
    renderToolbar('/projects/p1/threads/t1?left=factory');
    fireEvent.click(view('grid'));
    expect(screen.getByTestId('location')).toHaveTextContent('/threads');
    expect(isActive('grid')).toBe(true);
  });

  test('the grid is its own view, and choosing it again does nothing', () => {
    renderToolbar('/threads');
    expect(isActive('grid')).toBe(true);
    fireEvent.click(view('grid'));
    expect(screen.getByTestId('location')).toHaveTextContent('/threads');
  });

  test('an open view of the More menu marks the menu', () => {
    useUIStore.setState({ analyticsOpen: true });
    renderToolbar('/analytics');
    expect(screen.getByTestId('app-sidebar-more').getAttribute('data-active')).toBe('true');
  });

  test('a view switch tells the next view to restore itself', () => {
    renderToolbar('/projects/p1/threads/t1');
    fireEvent.click(view('factory'));
    expect(screen.getByTestId('nav-state')).toHaveTextContent('{"viewSwitch":true}');
  });

  test('the bar holds the daily views; the others are in the More menu', async () => {
    useSidebarProjectStore.getState().setProjectId('p1');
    renderToolbar('/');
    const primary = screen.getByTestId('app-sidebar-primary-group');
    const secondary = screen.getByTestId('app-sidebar-secondary-group');
    // Every tool is on the left; only the user is at the right end.
    expect(secondary).not.toHaveClass('ml-auto');
    const user = screen.getByTestId('app-sidebar-user-menu');
    expect(secondary).not.toContainElement(user);
    expect(user.parentElement).toHaveClass('ml-auto');
    const buttonIds = (group: HTMLElement) =>
      within(group)
        .getAllByRole('button')
        .map((button) => button.dataset.testid);
    const create = screen.getByTestId('app-sidebar-create-group');
    expect(buttonIds(create)).toEqual(['sidebar-new-thread', 'sidebar-new-project']);
    expect(create.compareDocumentPosition(primary)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(buttonIds(primary)).toEqual(
      ['pulse', 'grid', 'kanban', 'factory', 'inbox', 'workflows'].map(
        (id) => `app-sidebar-view-${id}`,
      ),
    );
    expect(secondary).toContainElement(screen.getByTestId('sidebar-activity'));
    const inMenu = ['analytics', 'artifacts', 'code-tours'];
    for (const id of inMenu) {
      expect(screen.queryByTestId(`app-sidebar-view-${id}`)).toBeNull();
    }

    await openMore();
    expect(screen.getAllByRole('menuitem').map((item) => item.dataset.testid)).toEqual(
      inMenu.map((id) => `app-sidebar-view-${id}`),
    );
    fireEvent.click(view('analytics'));
    expect(screen.getByTestId('location')).toHaveTextContent('/analytics');
  });

  test('the inbox has a dot while something is pending', () => {
    seedAutomations({ inbox: [pendingInboxItem] });
    renderToolbar('/');
    // A dot, not a number: the count is in the button's name.
    expect(screen.getByTestId('app-sidebar-inbox-dot')).toBeInTheDocument();
    expect(view('inbox')).toHaveTextContent(/^$/);
    expect(view('inbox')).toHaveAccessibleName('Automation Inbox · automationInbox.pendingCount:1');
  });

  test('the workflows button has a dot while a run waits for the user, in any project', () => {
    seedWorkflowApprovals([buildWorkflowApproval({ projectId: 'not-picked' })]);
    renderToolbar('/');
    expect(screen.getByTestId('app-sidebar-workflows-dot')).toBeInTheDocument();
    expect(view('workflows')).toHaveAccessibleName(/pendingCount:1/);
  });

  test('the activity panel opens from the bar', async () => {
    renderToolbar('/');
    fireEvent.click(screen.getByTestId('sidebar-activity'));
    await flushAsyncUpdates();
    expect(screen.getByTestId('activity-panel')).toBeInTheDocument();
  });

  test('the project filter is in the bar and opens the filter window, like Ctrl+K', () => {
    useUIStore.setState({ commandPaletteOpen: false });
    renderToolbar('/kanban');
    fireEvent.click(screen.getByTestId('sidebar-project-filter'));
    expect(useUIStore.getState().commandPaletteOpen).toBe(true);
    act(() => useUIStore.setState({ commandPaletteOpen: false }));
  });

  for (const route of ['/threads', '/kanban', '/factory', '/analytics']) {
    test(`${route} has add project and new thread`, () => {
      renderToolbar(route);
      const create = screen.getByTestId('app-sidebar-create-group');
      expect(create).toContainElement(screen.getByTestId('sidebar-new-project'));
      expect(create).toContainElement(screen.getByTestId('sidebar-new-thread'));
    });
  }

  test("new thread starts one the shown view's way", () => {
    const run = mock(() => {});
    useNewThreadAction.setState({ run, waitingForGrid: false });
    renderToolbar('/kanban');
    fireEvent.click(screen.getByTestId('sidebar-new-thread'));
    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('location')).toHaveTextContent('/kanban');
    useNewThreadAction.setState({ run: null });
  });

  test('new thread in a view that starts none opens the grid, which starts it', () => {
    useNewThreadAction.setState({ run: null, waitingForGrid: false });
    renderToolbar('/factory');
    fireEvent.click(screen.getByTestId('sidebar-new-thread'));
    expect(screen.getByTestId('location')).toHaveTextContent('/threads');
    expect(useNewThreadAction.getState().waitingForGrid).toBe(true);
    useNewThreadAction.setState({ waitingForGrid: false });
  });

  test('opens the preferences from the user menu', async () => {
    renderToolbar('/');
    expect(screen.queryByTestId('app-sidebar-preferences')).toBeNull();
    fireEvent.click(screen.getByTestId('app-sidebar-user-menu'));
    await flushAsyncUpdates();
    expect(screen.getByTestId('app-sidebar-user-name')).toHaveTextContent('Ana Ruiz@ana');
    // One way in: every settings page, GitHub included, is in that dialog.
    expect(screen.getAllByRole('menuitem').map((item) => item.dataset.testid)).toEqual([
      'app-sidebar-preferences',
      'app-sidebar-project-settings',
      'app-sidebar-user-shortcuts',
      'app-sidebar-logout',
    ]);
    fireEvent.click(screen.getByTestId('app-sidebar-preferences'));
    // A dialog over the current view: the URL does not change.
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/);
    expect(useUIStore.getState().generalSettingsOpen).toBe(true);
    expect(useUIStore.getState().activePreferencesPage).toBe('general');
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
      renderToolbar('/kanban?projects=p1');
      expect(screen.queryByTestId('app-sidebar-project-switcher')).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId('app-sidebar-user-menu'));
      await flushAsyncUpdates();
      fireEvent.click(screen.getByTestId('app-sidebar-project-settings'));
      await flushAsyncUpdates();
      // Accents and case do not matter.
      fireEvent.change(screen.getByTestId('app-sidebar-project-settings-search'), {
        target: { value: 'BÉTA' },
      });
      await flushAsyncUpdates();
      expect(screen.queryByTestId('app-sidebar-project-settings-p1')).toBeNull();
      fireEvent.click(screen.getByTestId('app-sidebar-project-settings-p2'));
      expect(screen.getByTestId('location')).toHaveTextContent('/kanban');
      expect(useUIStore.getState().settingsOpen).toBe(true);
      expect(useUIStore.getState().activeSettingsPage).toBe('general');
      expect(useProjectStore.getState().selectedProjectId).toBe('p2');
      // Opening settings never changes what the views show.
      expect(useSidebarProjectStore.getState().projectIds).toEqual(['p1']);
    });

    // Regression: the button was hidden unless exactly one project was picked.
    for (const picked of [[], ['p1', 'p2']]) {
      test(`workflows with ${picked.length} picked projects opens the view that asks for one`, () => {
        useSidebarProjectStore.getState().setProjectIds(picked);
        renderToolbar('/kanban');
        fireEvent.click(view('workflows'));
        expect(screen.getByTestId('location')).toHaveTextContent(/^\/workflows$/);
        expect(isActive('workflows')).toBe(true);
      });
    }

    test("workflows with one picked project opens that project's", () => {
      useSidebarProjectStore.getState().setProjectIds(['p2']);
      renderToolbar('/projects/p2/threads/t1');
      fireEvent.click(view('workflows'));
      expect(screen.getByTestId('location')).toHaveTextContent('/projects/p2/workflows');
    });
  });
});
