import { describe, test, expect, vi, beforeEach, mock } from 'bun:test';

import type { GitStatusInfo, Thread } from '@funny/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { errAsync, okAsync } from 'neverthrow';

import { useNewThreadAction } from '@/components/app-toolbar/new-thread-action';
import { takePendingGridOpen } from '@/components/live-columns/grid-thread-opener';
import { ThreadList } from '@/components/sidebar/ThreadList';
import { resetGitStatusScopes, resolveThreadScope } from '@/data/git/scopes';
import { seedGitStatus } from '@/data/git/testing';
import { projectRoleQuery } from '@/data/projects/role';
import { buildProject, withProjects } from '@/data/projects/testing';
import { getDataLayer } from '@/data/runtime';
import { buildThread, seedThreadIndex, withThreadIndex } from '@/data/threads/testing';
import { useNavigatorStore } from '@/stores/navigator-store';
import { useProjectOrderStore } from '@/stores/project-order-store';
import { useProjectStore } from '@/stores/project-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';
import { useThreadGroupsStore } from '@/stores/thread-groups-store';
import { useThreadReadStore } from '@/stores/thread-read-store';
import { useThreadStore } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';

import { mockT } from '../helpers/mock-i18n';
import { renderWithProviders } from '../helpers/render';
import { seedThreads } from '../helpers/seed-thread-state';

const mockNavigate = vi.fn();
const mockEnsureBranch = vi.fn().mockResolvedValue(true);

// The list loads the project's git statuses on mount; the tests seed them instead.
const actualLibApiGit = { ...(await import('@/lib/api/git')) };
mock.module('@/lib/api/git', () => ({
  ...actualLibApiGit,
  gitApi: {
    ...actualLibApiGit.gitApi,
    getGitStatuses: vi.fn(() => okAsync({ statuses: [] })),
  },
}));

// Selecting a row loads its thread, events and the project's branches; answer them
// here instead of letting the requests leave the test.
const offline = () => errAsync({ type: 'INTERNAL' as const, message: 'offline in tests' });
const mockOpenDirectory = vi.fn(() => okAsync({ ok: true }));
const actualLibApi = { ...(await import('@/lib/api')) };
mock.module('@/lib/api', () => ({
  ...actualLibApi,
  api: {
    ...actualLibApi.api,
    getThread: vi.fn(offline),
    getThreadEvents: vi.fn(offline),
    openDirectory: mockOpenDirectory,
  },
}));
const actualLibApiProjects = { ...(await import('@/lib/api/projects')) };
mock.module('@/lib/api/projects', () => ({
  ...actualLibApiProjects,
  projectsApi: {
    ...actualLibApiProjects.projectsApi,
    getMyProjectRole: vi.fn(() => okAsync({ role: 'owner' })),
    listBranches: vi.fn(() =>
      okAsync({ branches: [], remoteBranches: [], defaultBranch: 'main', currentBranch: 'main' }),
    ),
  },
}));

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: mockT,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

mock.module('@/hooks/use-stable-navigate', () => ({
  useStableNavigate: () => mockNavigate,
}));

mock.module('@/hooks/use-branch-switch', () => ({
  useBranchSwitch: () => ({
    ensureBranch: mockEnsureBranch,
    branchSwitchDialog: null,
  }),
}));

mock.module('@/hooks/use-minute-tick', () => ({
  useMinuteTick: () => {},
  // The rows' "time ago" labels read the clock through these (use-time-ago.ts).
  subscribeMinuteTick: () => () => {},
  readMinuteTick: () => Date.now(),
}));

interface DropTarget {
  element: Element;
  canDrop: (args: { source: { data: object } }) => boolean;
  onDrop: (args: { self: { data: object }; source: { data: object } }) => void;
}
const dropTargets: DropTarget[] = [];
mock.module('@atlaskit/pragmatic-drag-and-drop/element/adapter', () => ({
  draggable: vi.fn(() => () => {}),
  dropTargetForElements: vi.fn((target: DropTarget) => {
    dropTargets.push(target);
    return () => {};
  }),
}));

function getVisibleThreadRows() {
  const all = screen.getAllByTestId(/^thread-item-/);
  const ids = new Set(all.map((el) => el.getAttribute('data-testid') ?? ''));
  return all.filter((el) => {
    const testId = el.getAttribute('data-testid') ?? '';
    // The row's hover Done button is `thread-item-done-<id>`: skip it when its row is listed.
    const isDoneButton =
      testId.startsWith('thread-item-done-') && ids.has(testId.replace('done-', ''));
    return !testId.includes('attachments') && !testId.includes('-more-') && !isDoneButton;
  });
}

/** Without `completedAt`, so once it ended it is listed by project only, not in the Inbox. */
function makeThread(id: string, overrides: Partial<Thread> = {}): Thread {
  return buildThread({
    id,
    title: `Thread ${id}`,
    createdAt: '2026-01-02T00:00:00.000Z',
    ...overrides,
  });
}

function makeStatus(overrides: Partial<GitStatusInfo> = {}): GitStatusInfo {
  return {
    threadId: 't-pr',
    branchKey: 'p1:feature/pr',
    state: 'pushed',
    dirtyFileCount: 0,
    unpushedCommitCount: 0,
    unpulledCommitCount: 0,
    hasRemoteBranch: true,
    isMergedIntoBase: false,
    linesAdded: 0,
    linesDeleted: 0,
    ...overrides,
  };
}

const noopHandlers = {
  onRenameThread: vi.fn(),
  onArchiveThread: vi.fn(),
  onDeleteThread: vi.fn(),
  onDeleteProject: vi.fn(),
};

describe('ThreadList', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useThreadReadStore.setState({ readAt: {} });
    localStorage.clear();
    useThreadGroupsStore.setState({
      collapsed: { inbox: false, projects: false, 'recent-done': false },
    });
    useProjectStore.setState(
      withProjects({
        projects: [buildProject({ id: 'p1', name: 'My Project', path: '/repo' })],
        expandedProjects: new Set(['p1']),
      }),
    );
    useThreadStore.setState(
      withThreadIndex({
        ...seedThreads({ p1: [] }),
        scratchThreadIds: [],
        selectedThreadId: null,
        activeThread: null,
      }),
    );
    useUIStore.setState({ gridSelectedThreadId: null });
    seedGitStatus([]);
  });

  test('a project without visible threads stays, and says it has none', () => {
    useThreadStore.setState(
      withThreadIndex({
        ...seedThreads({
          p1: [makeThread('idle-1', { status: 'idle' })],
        }),
        scratchThreadIds: [],
      }),
    );

    renderWithProviders(<ThreadList {...noopHandlers} />);

    expect(screen.getByTestId('sidebar-project-toggle-p1')).toHaveTextContent('My Project');
    expect(screen.getByTestId('sidebar-project-empty-p1')).toHaveTextContent(
      'sidebar.noOtherThreads',
    );
  });

  test('without projects or threads, Projects says there are none', () => {
    useProjectStore.setState(withProjects({ projects: [] }));

    renderWithProviders(<ThreadList {...noopHandlers} />);

    expect(screen.getByTestId('activity-no-threads')).toBeInTheDocument();
  });

  test('with projects picked, only those are listed, also without threads', () => {
    useProjectStore.setState(
      withProjects({
        projects: [
          buildProject({ id: 'p1', name: 'My Project', path: '/repo' }),
          buildProject({ id: 'p2', name: 'Other', path: '/other' }),
        ],
      }),
    );
    const pick = (projectIds: string[], scratchPicked: boolean) =>
      act(() => useSidebarProjectStore.setState({ projectIds, scratchPicked }));

    renderWithProviders(<ThreadList {...noopHandlers} />);
    try {
      expect(screen.getAllByTestId(/^sidebar-project-toggle-/)).toHaveLength(2);

      pick(['p2'], false);
      expect(screen.queryByTestId('sidebar-project-toggle-p1')).not.toBeInTheDocument();
      expect(screen.getByTestId('sidebar-project-toggle-p2')).toBeInTheDocument();

      pick([], true);
      expect(screen.queryAllByTestId(/^sidebar-project-toggle-/)).toHaveLength(0);
    } finally {
      pick([], false);
    }
  });

  test('renders running and completed threads but hides idle ones', () => {
    useThreadStore.setState(
      withThreadIndex({
        ...seedThreads({
          p1: [
            makeThread('idle-1', { status: 'idle' }),
            makeThread('done-1', { status: 'completed', title: 'Done thread' }),
            makeThread('run-1', { status: 'running', title: 'Running thread' }),
          ],
        }),
        scratchThreadIds: [],
      }),
    );

    renderWithProviders(<ThreadList {...noopHandlers} />);

    // In the Inbox and under its project.
    expect(screen.getAllByTestId('thread-item-run-1')).toHaveLength(2);
    expect(screen.getByTestId('thread-item-done-1')).toBeInTheDocument();
    expect(screen.queryByTestId('thread-item-idle-1')).not.toBeInTheDocument();
  });

  test('the done list shows only done threads, most recently moved first', () => {
    useThreadStore.setState(
      withThreadIndex({
        ...seedThreads({
          p1: [
            makeThread('active-1', { status: 'completed' }),
            makeThread('done-old', {
              status: 'completed',
              stage: 'done',
              updatedAt: '2026-01-03T00:00:00.000Z',
            }),
            makeThread('done-new', {
              status: 'completed',
              stage: 'done',
              updatedAt: '2026-01-05T00:00:00.000Z',
            }),
            makeThread('done-archived', { status: 'completed', stage: 'done', archived: true }),
          ],
        }),
        scratchThreadIds: [],
      }),
    );

    renderWithProviders(<ThreadList {...noopHandlers} variant="done" />);

    expect(screen.getByTestId('sidebar-recent-done-toggle')).toHaveTextContent('Recently done');
    expect(getVisibleThreadRows().map((el) => el.dataset.testid)).toEqual([
      'thread-item-done-new',
      'thread-item-done-old',
    ]);
  });

  test('a collapsed group shows how many threads it hides, and is remembered', () => {
    useThreadStore.setState(
      withThreadIndex({
        ...seedThreads({
          p1: [
            makeThread('d1', { status: 'completed', stage: 'done' }),
            makeThread('d2', { status: 'completed', stage: 'done' }),
          ],
        }),
        scratchThreadIds: [],
      }),
    );
    useThreadGroupsStore.setState({
      collapsed: { inbox: false, projects: false, 'recent-done': true },
    });

    renderWithProviders(<ThreadList {...noopHandlers} variant="done" />);

    expect(screen.queryByTestId('thread-item-d1')).not.toBeInTheDocument();
    expect(screen.getByTestId('sidebar-recent-done-count')).toHaveTextContent('2');

    fireEvent.click(screen.getByTestId('sidebar-recent-done-toggle'));
    expect(screen.getByTestId('thread-item-d1')).toBeInTheDocument();
    expect(screen.queryByTestId('sidebar-recent-done-count')).not.toBeInTheDocument();
    expect(localStorage.getItem('funny:thread-group-collapsed:recent-done')).toBe('false');
  });

  describe('Projects', () => {
    const at = (day: number) => `2026-01-0${day}T00:00:00.000Z`;
    const seed = (rows: Record<string, Thread[]>) =>
      useThreadStore.setState(withThreadIndex({ ...seedThreads(rows), scratchThreadIds: [] }));
    const local = (id: string, day: number, overrides: Partial<Thread> = {}) =>
      makeThread(id, { branch: 'main', mode: 'local', createdAt: at(day), ...overrides });

    beforeEach(() => {
      useProjectStore.setState(
        withProjects({
          projects: [
            buildProject({ id: 'p1', name: 'My Project', path: '/repo' }),
            buildProject({ id: 'p2', name: 'Other', path: '/other' }),
          ],
          expandedProjects: new Set<string>(),
        }),
      );
    });

    test('threads are under their project, the projects by name whichever has the latest thread', () => {
      seed({
        p1: [local('a-old', 1), local('a-new', 3)],
        p2: [local('b', 4, { projectId: 'p2' })],
      });
      renderWithProviders(<ThreadList {...noopHandlers} />);
      expect(
        screen.getAllByTestId(/^sidebar-project-toggle-/).map((header) => header.textContent),
      ).toEqual(['My Project', 'Other']);
      expect(getVisibleThreadRows().map((el) => el.dataset.testid)).toEqual([
        'thread-item-a-new',
        'thread-item-a-old',
        'thread-item-b',
      ]);
      expect(screen.getByTestId('sidebar-project-list-p1')).toContainElement(
        screen.getByTestId('thread-item-a-new'),
      );
    });

    test('a project dropped below another stays there', () => {
      dropTargets.length = 0;
      seed({ p1: [local('a', 1)], p2: [local('b', 2, { projectId: 'p2' })] });
      renderWithProviders(<ThreadList {...noopHandlers} />);
      const headers = () =>
        screen.getAllByTestId(/^sidebar-project-toggle-/).map((header) => header.textContent);
      const other = dropTargets.find(({ element }) =>
        element.contains(screen.getByTestId('sidebar-project-toggle-p2')),
      )!;
      const source = { data: { type: 'sidebar-project', projectId: 'p1' } };
      expect(other.canDrop({ source })).toBe(true);
      expect(other.canDrop({ source: { data: { type: 'grid-thread' } } })).toBe(false);
      act(() => other.onDrop({ self: { data: {} }, source }));
      expect(headers()).toEqual(['Other', 'My Project']);
      expect(localStorage.getItem('funny:project-order')).toBe('p2,p1');
      act(() => useProjectOrderStore.getState().setOrder([]));
    });

    test('a row does not repeat its project; its tooltip names the project and its own branch', async () => {
      seed({
        p1: [
          local('a', 1),
          local('wt', 2, {
            mode: 'worktree',
            branch: 'feat/x',
            baseBranch: 'main',
            worktreePath: '/wt/x',
          }),
        ],
        p2: [local('b', 3, { projectId: 'p2' })],
      });
      renderWithProviders(<ThreadList {...noopHandlers} />);
      for (const id of ['a', 'b', 'wt']) {
        expect(screen.getByTestId(`thread-item-${id}`)).toBeInTheDocument();
        expect(screen.queryByTestId(`thread-place-${id}`)).not.toBeInTheDocument();
      }
      fireEvent.mouseEnter(screen.getByTestId('thread-item-wt'));
      fireEvent.mouseMove(screen.getByTestId('thread-item-wt'));
      expect(await screen.findByTestId('thread-row-details-wt-branch')).toHaveTextContent(
        /^feat\/x$/,
      );
    });

    test('a pinned thread is outside its project’s group, so it names the project', () => {
      seed({
        p1: [local('a', 1, { pinned: true })],
        p2: [local('b', 2, { projectId: 'p2' })],
      });
      renderWithProviders(<ThreadList {...noopHandlers} />);
      expect(screen.getByTestId('thread-place-a')).toHaveTextContent('My Project');
      expect(screen.getByTestId('thread-item-b')).toBeInTheDocument();
      expect(screen.queryByTestId('thread-place-b')).not.toBeInTheDocument();
    });

    test('a collapsed project hides its threads, shows their count and is remembered', () => {
      seed({
        p1: [local('a1', 1), local('a2', 2)],
        p2: [local('b', 3, { projectId: 'p2' })],
      });
      renderWithProviders(<ThreadList {...noopHandlers} />);
      const header = screen.getByTestId('sidebar-project-toggle-p1');
      fireEvent.click(header);
      expect(screen.queryByTestId('thread-item-a1')).not.toBeInTheDocument();
      expect(screen.getByTestId('thread-item-b')).toBeInTheDocument();
      expect(header).toHaveTextContent('My Project2');
      expect(header).toHaveAttribute('aria-expanded', 'false');
      expect(localStorage.getItem('funny:thread-group-collapsed:project:p1')).toBe('true');
    });
  });

  test('the Projects section collapses, shows how many threads it hides and is remembered', () => {
    useThreadStore.setState(
      withThreadIndex({
        ...seedThreads({ p1: [makeThread('a'), makeThread('b')] }),
        scratchThreadIds: [],
      }),
    );
    renderWithProviders(<ThreadList {...noopHandlers} />);
    const toggle = screen.getByTestId('sidebar-projects-toggle');
    expect(toggle.querySelector('.lucide-chevron-right')).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(screen.queryByTestId('sidebar-project-toggle-p1')).not.toBeInTheDocument();
    expect(screen.getByTestId('sidebar-projects-count')).toHaveTextContent('2');
    expect(localStorage.getItem('funny:thread-group-collapsed:projects')).toBe('true');

    fireEvent.click(toggle);
    expect(screen.getByTestId('sidebar-project-toggle-p1')).toBeInTheDocument();
  });

  describe('project header', () => {
    const showProject = async () => {
      useThreadStore.setState(
        withThreadIndex({ ...seedThreads({ p1: [makeThread('a')] }), scratchThreadIds: [] }),
      );
      renderWithProviders(<ThreadList {...noopHandlers} />);
      return screen.getByTestId('sidebar-project-toggle-p1');
    };
    const openMenu = async () => {
      await showProject();
      fireEvent.click(screen.getByTestId('sidebar-project-menu-p1'));
      await screen.findByTestId('sidebar-project-settings-p1');
    };

    test('the folder is open while the threads show and closed when collapsed, with no chevron', async () => {
      const header = await showProject();
      expect(header.querySelector('.lucide-folder-open')).toBeInTheDocument();
      fireEvent.click(header);
      expect(header.querySelector('.lucide-folder-open')).not.toBeInTheDocument();
      expect(header.querySelector('.lucide-folder')).toBeInTheDocument();
      expect(header.querySelector('.lucide-chevron-right')).not.toBeInTheDocument();
    });

    test('its + starts a thread on the project, without collapsing it', async () => {
      const run = vi.fn();
      useNewThreadAction.setState({ run });
      await showProject();
      fireEvent.click(screen.getByTestId('sidebar-project-new-thread-p1'));
      expect(run).toHaveBeenCalledWith('p1');
      expect(screen.getByTestId('thread-item-a')).toBeInTheDocument();
      useNewThreadAction.setState({ run: null });
    });

    test('its menu opens the settings', async () => {
      const openProjectSettings = vi.fn();
      useUIStore.setState({ openProjectSettings });
      await openMenu();
      fireEvent.click(screen.getByTestId('sidebar-project-settings-p1'));
      expect(openProjectSettings).toHaveBeenCalledWith('p1', 'general');
      // The header did not collapse.
      expect(screen.getByTestId('thread-item-a')).toBeInTheDocument();
    });

    test('its menu opens the folder', async () => {
      await openMenu();
      fireEvent.click(screen.getByTestId('sidebar-project-open-directory-p1'));
      expect(mockOpenDirectory).toHaveBeenCalledWith({ path: '/repo' });
    });

    test('its menu asks to delete the project', async () => {
      await openMenu();
      fireEvent.click(screen.getByTestId('sidebar-project-delete-p1'));
      expect(noopHandlers.onDeleteProject).toHaveBeenCalledWith('p1', 'My Project');
    });

    test('who cannot delete the project is not offered it', async () => {
      const { queryClient } = getDataLayer();
      const { queryKey } = projectRoleQuery('p1');
      queryClient.setQueryData(queryKey, 'member');
      await openMenu();
      expect(screen.queryByTestId('sidebar-project-delete-p1')).not.toBeInTheDocument();
      queryClient.removeQueries({ queryKey });
    });
  });

  test('the done list renders nothing without done threads', () => {
    useThreadStore.setState(
      withThreadIndex({
        ...seedThreads({ p1: [makeThread('active-1', { status: 'completed' })] }),
        scratchThreadIds: [],
      }),
    );

    const { container } = renderWithProviders(<ThreadList {...noopHandlers} variant="done" />);

    expect(container).toBeEmptyDOMElement();
  });

  describe('a project with many threads', () => {
    const many = (projectId: string, count: number) =>
      Array.from({ length: count }, (_, i) =>
        makeThread(`${projectId}-${i}`, {
          projectId,
          status: 'completed',
          createdAt: `2026-01-${String(i + 1).padStart(2, '0')}T00:00:00.000Z`,
        }),
      );
    const seed = (rows: Record<string, Thread[]>) =>
      useThreadStore.setState(withThreadIndex({ ...seedThreads(rows), scratchThreadIds: [] }));

    const rowsOf = (projectId: string) => {
      const list = screen.getByTestId(`sidebar-project-list-${projectId}`);
      return getVisibleThreadRows()
        .filter((row) => list.contains(row))
        .map((row) => row.dataset.testid);
    };
    const action = (key: 'more' | 'less' | 'search', projectId = 'p1') =>
      screen.queryByTestId(`sidebar-project-${key}-${projectId}`);

    test('each project shows its first eight, running ones first, and says how many are left', () => {
      seed({
        p1: [...many('p1', 10), makeThread('run-1', { status: 'running' })],
        p2: many('p2', 8),
      });
      renderWithProviders(<ThreadList {...noopHandlers} />);

      expect(rowsOf('p1')).toEqual([
        'thread-item-run-1',
        ...[9, 8, 7, 6, 5, 4, 3].map((i) => `thread-item-p1-${i}`),
      ]);
      expect(rowsOf('p2')).toHaveLength(8);
      expect(screen.getByTestId('sidebar-project-list-p1')).toContainElement(action('more'));
      expect(action('more')).toHaveTextContent('sidebar.moreThreads');
      expect(action('search')).not.toBeInTheDocument();
      expect(action('more', 'p2')).not.toBeInTheDocument();
      expect(action('search', 'p2')).not.toBeInTheDocument();
    });

    test('each click shows ten more of that project alone, and Show less goes back', () => {
      seed({ p1: many('p1', 21), p2: many('p2', 9) });
      renderWithProviders(<ThreadList {...noopHandlers} />);

      fireEvent.click(action('more')!);
      expect(rowsOf('p1')).toHaveLength(18);
      expect(rowsOf('p2')).toHaveLength(8);
      expect(action('less')).toBeInTheDocument();

      fireEvent.click(action('more')!);
      expect(rowsOf('p1')).toHaveLength(21);
      expect(action('more')).not.toBeInTheDocument();

      fireEvent.click(action('less')!);
      expect(rowsOf('p1')).toHaveLength(8);
      expect(action('less')).not.toBeInTheDocument();
    });

    test('the user chooses how many each project shows, and Show less goes back to that', () => {
      const setLimit = useSettingsStore.getState().setProjectThreadsLimit;
      try {
        setLimit(5);
        seed({ p1: many('p1', 25), p2: many('p2', 6) });
        renderWithProviders(<ThreadList {...noopHandlers} />);
        expect(rowsOf('p1')).toHaveLength(5);
        expect(rowsOf('p2')).toHaveLength(5);

        fireEvent.click(action('more')!);
        expect(rowsOf('p1')).toHaveLength(15);
        // A project opened further than the new limit stays open; the others follow it.
        act(() => setLimit(10));
        expect(rowsOf('p1')).toHaveLength(15);
        expect(rowsOf('p2')).toHaveLength(6);
        fireEvent.click(action('less')!);
        expect(rowsOf('p1')).toHaveLength(10);

        // A limit above what a project was opened to wins, with nothing to close.
        fireEvent.click(action('more')!);
        fireEvent.click(action('less')!);
        act(() => setLimit(20));
        expect(rowsOf('p1')).toHaveLength(20);
        expect(action('less')).not.toBeInTheDocument();
      } finally {
        act(() => setLimit(8));
      }
    });

    test('a project with threads that are not loaded does not give a false count', () => {
      seed({ p1: many('p1', 10), p2: many('p2', 3) });
      seedThreadIndex({
        threadIdsByProject: {
          p1: many('p1', 10).map((th) => th.id),
          p2: many('p2', 3).map((th) => th.id),
        },
        threadTotalByProject: { p1: 900, p2: 60 },
      });
      renderWithProviders(<ThreadList {...noopHandlers} />);
      expect(action('more')).toHaveTextContent('sidebar.moreThreadsAtLeast');
      // Nothing left to open here, but the project has more: the search reaches them.
      expect(action('more', 'p2')).not.toBeInTheDocument();
      expect(action('search', 'p2')).toBeInTheDocument();
    });

    test('Search all opens the thread search popup on that project', () => {
      seed({ p1: many('p1', 9) });
      useUIStore.setState({ threadSearchOpen: false, threadSearchProjectId: undefined });
      mockNavigate.mockClear();

      renderWithProviders(<ThreadList {...noopHandlers} />);
      fireEvent.click(action('more')!);
      fireEvent.click(action('search')!);

      expect(useUIStore.getState()).toMatchObject({
        threadSearchOpen: true,
        threadSearchProjectId: 'p1',
      });
      expect(mockNavigate).not.toHaveBeenCalled();
      // Opened again without naming a project, it starts on the open thread's.
      act(() => useUIStore.getState().setThreadSearchOpen(true));
      expect(useUIStore.getState().threadSearchProjectId).toBeUndefined();
    });
  });

  test('includes scratch threads in the activity list', () => {
    const scratch = makeThread('scratch-1', {
      isScratch: true,
      projectId: '',
      status: 'running',
      title: 'Scratch idea',
    });

    useThreadStore.setState(
      withThreadIndex({
        threadsById: { 'scratch-1': scratch },
        threadIdsByProject: {},
        scratchThreadIds: ['scratch-1'],
      }),
    );

    renderWithProviders(<ThreadList {...noopHandlers} />);

    const list = within(screen.getByTestId('sidebar-project-list-scratch'));
    expect(list.getByTestId('thread-item-scratch-1')).toBeInTheDocument();
    expect(list.getByTestId('thread-scratch-badge-scratch-1')).toHaveTextContent('Scratch');
  });

  describe('inbox group', () => {
    const rowIds = () => getVisibleThreadRows().map((el) => el.dataset.testid);
    const inboxRowIds = () =>
      Array.from(
        screen.getByTestId('sidebar-inbox-list').querySelectorAll('[data-testid^="thread-item-"]'),
      )
        .map((el) => el.getAttribute('data-testid'))
        .filter((id) => rowIds().includes(id ?? undefined));

    test('lists pinned threads under an Inbox header above the ones listed by project, in order', () => {
      useThreadStore.setState(
        withThreadIndex({
          ...seedThreads({
            p1: [
              makeThread('old', { status: 'completed', createdAt: '2026-01-01T00:00:00.000Z' }),
              makeThread('pin-old', {
                status: 'completed',
                pinned: true,
                completedAt: '2026-01-02T00:00:00.000Z',
              }),
              makeThread('new', { status: 'completed', createdAt: '2026-01-05T00:00:00.000Z' }),
              makeThread('pin-new', {
                status: 'completed',
                pinned: true,
                completedAt: '2026-01-04T00:00:00.000Z',
              }),
              makeThread('mid', { status: 'completed', createdAt: '2026-01-03T00:00:00.000Z' }),
            ],
          }),
          scratchThreadIds: [],
        }),
      );

      renderWithProviders(<ThreadList {...noopHandlers} />);

      expect(screen.getByTestId('sidebar-inbox-toggle')).toHaveTextContent('Inbox');
      expect(rowIds()).toEqual([
        'thread-item-pin-new',
        'thread-item-pin-old',
        'thread-item-new',
        'thread-item-mid',
        'thread-item-old',
      ]);
      expect(inboxRowIds()).toEqual(['thread-item-pin-new', 'thread-item-pin-old']);
      // The Inbox is its own group, above (not inside) the Activity group.
      const activity = screen.getByTestId('sidebar-projects-list');
      expect(activity).toContainElement(screen.getByTestId('thread-item-new'));
      expect(activity).not.toContainElement(screen.getByTestId('thread-item-pin-new'));
      expect(
        screen
          .getByTestId('sidebar-inbox-toggle')
          .compareDocumentPosition(screen.getByTestId('sidebar-projects-list')) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    test('shows no Inbox when nothing is pinned or ended', () => {
      useThreadStore.setState(
        withThreadIndex({
          ...seedThreads({
            p1: [
              makeThread('a', { status: 'completed', createdAt: '2026-01-01T00:00:00.000Z' }),
              makeThread('b', { status: 'completed', createdAt: '2026-01-02T00:00:00.000Z' }),
            ],
          }),
          scratchThreadIds: [],
        }),
      );

      renderWithProviders(<ThreadList {...noopHandlers} />);

      expect(screen.queryByTestId('sidebar-inbox-toggle')).not.toBeInTheDocument();
      expect(rowIds()).toEqual(['thread-item-b', 'thread-item-a']);
    });

    test('a project whose threads are all pinned stays in Projects, and says it has no others', () => {
      useThreadStore.setState(
        withThreadIndex({
          ...seedThreads({
            p1: [
              makeThread('a', { status: 'completed', pinned: true }),
              makeThread('b', { status: 'completed', pinned: true }),
            ],
          }),
          scratchThreadIds: [],
        }),
      );

      renderWithProviders(<ThreadList {...noopHandlers} />);

      expect(screen.getByTestId('sidebar-inbox-toggle')).toBeInTheDocument();
      expect(screen.getByTestId('sidebar-project-empty-p1')).toHaveTextContent(
        'sidebar.noOtherThreads',
      );
      const header = screen.getByTestId('sidebar-project-toggle-p1');
      fireEvent.click(header);
      // Collapsed, it shows no count of zero.
      expect(header.textContent).toBe('My Project');
      fireEvent.click(header);
    });

    test('puts pinned scratch threads in the same Inbox', () => {
      const scratch = makeThread('scratch-pin', {
        isScratch: true,
        projectId: '',
        status: 'completed',
        pinned: true,
        completedAt: '2026-01-01T00:00:00.000Z',
      });
      const projectPin = makeThread('p-pin', {
        status: 'completed',
        pinned: true,
        completedAt: '2026-01-03T00:00:00.000Z',
      });
      const other = makeThread('p-other', {
        status: 'completed',
        createdAt: '2026-01-05T00:00:00.000Z',
      });
      useThreadStore.setState(
        withThreadIndex({
          threadsById: { 'scratch-pin': scratch, 'p-pin': projectPin, 'p-other': other },
          threadIdsByProject: { p1: ['p-pin', 'p-other'] },
          scratchThreadIds: ['scratch-pin'],
        }),
      );

      renderWithProviders(<ThreadList {...noopHandlers} />);

      expect(inboxRowIds()).toEqual(['thread-item-p-pin', 'thread-item-scratch-pin']);
      expect(rowIds()).toEqual([
        'thread-item-p-pin',
        'thread-item-scratch-pin',
        'thread-item-p-other',
      ]);
    });

    test('a thread moves between the groups as soon as its pin changes', () => {
      const a = makeThread('a', { status: 'completed', createdAt: '2026-01-02T00:00:00.000Z' });
      const b = makeThread('b', { status: 'completed', createdAt: '2026-01-01T00:00:00.000Z' });
      const seed = (rows: Thread[]) =>
        useThreadStore.setState(
          withThreadIndex({ ...seedThreads({ p1: rows }), scratchThreadIds: [] }),
        );
      seed([a, b]);

      renderWithProviders(<ThreadList {...noopHandlers} />);
      expect(screen.queryByTestId('sidebar-inbox-toggle')).not.toBeInTheDocument();

      act(() => seed([a, { ...b, pinned: true }]));
      expect(inboxRowIds()).toEqual(['thread-item-b']);
      expect(rowIds()).toEqual(['thread-item-b', 'thread-item-a']);

      act(() => seed([a, b]));
      expect(screen.queryByTestId('sidebar-inbox-toggle')).not.toBeInTheDocument();
      expect(rowIds()).toEqual(['thread-item-a', 'thread-item-b']);
    });

    test('has the last eight that ended, below the pinned and running ones, and reading one keeps it', () => {
      const ended = Array.from({ length: 10 }, (_, i) =>
        makeThread(`t${i}`, {
          status: i === 5 ? 'failed' : 'completed',
          completedAt: `2026-01-${String(i + 10)}T00:00:00.000Z`,
        }),
      );
      const pin = makeThread('pin', {
        status: 'completed',
        pinned: true,
        completedAt: '2026-01-01T00:00:00.000Z',
      });
      const seed = (rows: Thread[]) =>
        useThreadStore.setState(
          withThreadIndex({ ...seedThreads({ p1: rows }), scratchThreadIds: [] }),
        );
      seed([...ended, pin, makeThread('busy', { status: 'running' })]);

      renderWithProviders(<ThreadList {...noopHandlers} />);

      const latest = [9, 8, 7, 6, 5, 4, 3, 2].map((i) => `thread-item-t${i}`);
      expect(inboxRowIds()).toEqual(['thread-item-pin', 'thread-item-busy', ...latest]);
      // Only the pinned one says so, with one pin.
      expect(screen.getAllByRole('button', { name: 'Unpin' })).toEqual([
        screen.getByTestId('thread-pin-toggle-pin'),
      ]);
      // The project lists its own latest eight, those of the Inbox included, but not the pinned one.
      const project = within(screen.getByTestId('sidebar-project-list-p1'));
      for (const id of ['busy', 't9', 't8', 't7', 't6', 't5', 't4', 't3']) {
        expect(project.getByTestId(`thread-item-${id}`)).toBeInTheDocument();
      }
      expect(project.queryByTestId('thread-item-t2')).not.toBeInTheDocument();
      expect(project.queryByTestId('thread-item-pin')).not.toBeInTheDocument();

      act(() => useThreadReadStore.getState().markRead('t9', ended[9]?.completedAt));
      expect(inboxRowIds()).toEqual(['thread-item-pin', 'thread-item-busy', ...latest]);

      // A newer one takes the place of the oldest.
      const newer = makeThread('newer', {
        status: 'completed',
        completedAt: '2026-01-30T00:00:00.000Z',
      });
      act(() => seed([...ended, pin, newer]));
      expect(inboxRowIds()).toEqual([
        'thread-item-pin',
        'thread-item-newer',
        ...latest.slice(0, -1),
      ]);
    });

    // Regression: answering a thread of the Inbox made it disappear until it ended.
    test('a thread that runs again stays in it', () => {
      const other = makeThread('other', {
        status: 'completed',
        completedAt: '2026-01-10T00:00:00.000Z',
      });
      const seed = (overrides: Partial<Thread>) =>
        useThreadStore.setState(
          withThreadIndex({
            ...seedThreads({ p1: [other, makeThread('again', overrides)] }),
            scratchThreadIds: [],
          }),
        );
      seed({ status: 'completed', completedAt: '2026-01-05T00:00:00.000Z' });
      renderWithProviders(<ThreadList {...noopHandlers} />);
      expect(inboxRowIds()).toEqual(['thread-item-other', 'thread-item-again']);

      for (const status of ['running', 'waiting'] as const) {
        act(() => seed({ status, completedAt: undefined }));
        expect(inboxRowIds()).toEqual(['thread-item-again', 'thread-item-other']);
      }
    });

    test('a pinned done thread is in the Inbox, and in Recently done once unpinned', () => {
      const done = makeThread('done-pin', { status: 'running', stage: 'done', pinned: true });
      const seed = (rows: Thread[]) =>
        useThreadStore.setState(
          withThreadIndex({ ...seedThreads({ p1: rows }), scratchThreadIds: [] }),
        );
      seed([done]);

      renderWithProviders(
        <>
          <ThreadList {...noopHandlers} />
          <ThreadList {...noopHandlers} variant="done" />
        </>,
      );

      expect(inboxRowIds()).toEqual(['thread-item-done-pin']);
      expect(screen.getAllByTestId('thread-item-done-pin')).toHaveLength(1);
      expect(screen.queryByTestId('sidebar-recent-done-toggle')).not.toBeInTheDocument();

      act(() => seed([{ ...done, pinned: false }]));
      expect(screen.queryByTestId('sidebar-inbox-toggle')).not.toBeInTheDocument();
      expect(screen.getByTestId('sidebar-recent-done-list')).toContainElement(
        screen.getByTestId('thread-item-done-pin'),
      );
      expect(screen.getAllByTestId('thread-item-done-pin')).toHaveLength(1);
    });

    test('a pinned done thread that never ran stays in Recently done', () => {
      useThreadStore.setState(
        withThreadIndex({
          ...seedThreads({
            p1: [makeThread('idle', { status: 'idle', stage: 'done', pinned: true })],
          }),
          scratchThreadIds: [],
        }),
      );

      renderWithProviders(<ThreadList {...noopHandlers} variant="done" />);

      expect(screen.getByTestId('thread-item-idle')).toBeInTheDocument();
    });
  });

  test('renders a thread once when stale state lists it in project and scratch buckets', () => {
    const thread = makeThread('dupe-1', {
      status: 'completed',
      title: 'Only once',
    });

    useThreadStore.setState(
      withThreadIndex({
        threadsById: { 'dupe-1': thread },
        threadIdsByProject: { p1: ['dupe-1'] },
        scratchThreadIds: ['dupe-1'],
      }),
    );

    renderWithProviders(<ThreadList {...noopHandlers} />);

    expect(screen.getAllByTestId('thread-item-dupe-1')).toHaveLength(1);
  });

  test('opens a local conversation without requiring an available directory or branch', async () => {
    mockEnsureBranch.mockResolvedValue(false);
    const thread = makeThread('t-nav', {
      status: 'completed',
      branch: 'main',
      mode: 'local',
    });
    useThreadStore.setState(
      withThreadIndex({
        ...seedThreads({ p1: [thread] }),
        scratchThreadIds: [],
        selectedThreadId: null,
      }),
    );

    renderWithProviders(<ThreadList {...noopHandlers} />);

    fireEvent.click(screen.getByTestId('thread-item-t-nav'));

    await waitFor(() => {
      expect(mockEnsureBranch).not.toHaveBeenCalled();
      expect(mockNavigate).toHaveBeenCalledWith('/threads');
      expect(takePendingGridOpen()).toBe('t-nav');
    });
  });

  test('highlights the row matching the URL, not selectedThreadId', () => {
    const a = makeThread('t-a', { status: 'completed', title: 'A' });
    const b = makeThread('t-b', { status: 'completed', title: 'B' });
    useThreadStore.setState(
      withThreadIndex({
        ...seedThreads({ p1: [a, b] }),
        scratchThreadIds: [],
        // Store pointer deliberately points at A; the URL points at B. The
        // highlight must follow the URL (route-driven), proving it no longer
        // reads selectedThreadId.
        selectedThreadId: 't-a',
        activeThread: null,
      }),
    );

    renderWithProviders(<ThreadList {...noopHandlers} />, {
      route: '/projects/p1/threads/t-b',
    });

    // Selected rows get `bg-sidebar-selected text-foreground`; unselected get
    // `text-muted-foreground` (+ a hover:bg-accent/50, so match the exact combo).
    const rowB = screen.getByTestId('thread-item-t-b').parentElement;
    const rowA = screen.getByTestId('thread-item-t-a').parentElement;
    expect(rowB?.className).toContain('bg-sidebar-selected text-foreground');
    expect(rowA?.className).not.toContain('bg-sidebar-selected text-foreground');
    expect(rowA?.className).toContain('text-muted-foreground');
  });

  test('highlights the grid-selected thread while the grid view is open', () => {
    const a = makeThread('t-a', { status: 'completed', title: 'A' });
    const b = makeThread('t-b', { status: 'completed', title: 'B' });
    useThreadStore.setState(
      withThreadIndex({
        ...seedThreads({ p1: [a, b] }),
        scratchThreadIds: [],
      }),
    );
    useUIStore.setState({ gridSelectedThreadId: 't-a' });

    renderWithProviders(<ThreadList {...noopHandlers} />, { route: '/grid' });

    const rowA = screen.getByTestId('thread-item-t-a').parentElement;
    const rowB = screen.getByTestId('thread-item-t-b').parentElement;
    expect(rowA?.className).toContain('bg-sidebar-selected text-foreground');
    expect(rowB?.className).not.toContain('bg-sidebar-selected text-foreground');

    act(() => {
      useUIStore.getState().setGridSelectedThreadId('t-b');
    });

    expect(rowB?.className).toContain('bg-sidebar-selected text-foreground');
    expect(rowA?.className).not.toContain('bg-sidebar-selected text-foreground');
  });

  test('updates Activity row when PR metadata arrives for an existing git status', async () => {
    const thread = makeThread('t-pr', {
      branch: 'feature/pr',
      mode: 'local',
      title: 'PR branch thread',
    });
    useThreadStore.setState(
      withThreadIndex({
        ...seedThreads({ p1: [thread] }),
        scratchThreadIds: [],
      }),
    );
    seedGitStatus([[thread, makeStatus()]]);

    renderWithProviders(<ThreadList {...noopHandlers} />);

    expect(screen.queryByTestId(`thread-pr-badge-${thread.id}`)).not.toBeInTheDocument();

    act(() => {
      seedGitStatus([
        [
          thread,
          makeStatus({
            prNumber: 52,
            prState: 'OPEN',
            prUrl: 'https://github.com/example/repo/pull/52',
          }),
        ],
      ]);
    });

    await waitFor(() => {
      expect(screen.getByTestId(`thread-pr-badge-${thread.id}`)).toHaveTextContent('#52');
    });
  });

  test('shows the PR of a thread whose branch was merged away', async () => {
    const thread = makeThread('t-pr', {
      branch: undefined,
      baseBranch: 'main',
      mode: 'local',
      title: 'Merged PR thread',
    });
    const branchKey = 'tid:t-pr';
    useThreadStore.setState(
      withThreadIndex({
        ...seedThreads({ p1: [thread] }),
        scratchThreadIds: [],
      }),
    );
    seedGitStatus([
      [
        thread,
        makeStatus({
          branchKey,
          prNumber: 67,
          prState: 'OPEN',
          prUrl: 'https://github.com/example/repo/pull/67',
        }),
      ],
    ]);

    renderWithProviders(<ThreadList {...noopHandlers} />);

    await waitFor(() => {
      expect(screen.getByTestId(`thread-pr-badge-${thread.id}`)).toHaveTextContent('#67');
    });
  });

  // The list stays mounted under a view with no left pane, and when the user hides it.
  test('asks for no git status while the left pane is not on screen', () => {
    useThreadStore.setState(
      withThreadIndex({ ...seedThreads({ p1: [makeThread('t1')] }), scratchThreadIds: [] }),
    );
    resetGitStatusScopes();
    useUIStore.setState({ analyticsOpen: true });
    renderWithProviders(<ThreadList {...noopHandlers} />, { route: '/analytics' });
    expect(resolveThreadScope('p1')).toBeNull();

    act(() => useUIStore.setState({ analyticsOpen: false }));
    expect(resolveThreadScope('p1')).toEqual(['t1']);

    act(() => useNavigatorStore.getState().setHidden(true));
    expect(resolveThreadScope('p1')).toBeNull();
    act(() => useNavigatorStore.getState().setHidden(false));
    expect(resolveThreadScope('p1')).toEqual(['t1']);
  });
});
