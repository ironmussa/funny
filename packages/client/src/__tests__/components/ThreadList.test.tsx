import { describe, test, expect, vi, beforeEach, mock } from 'bun:test';

import type { GitStatusInfo, Thread } from '@funny/shared';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { errAsync, okAsync } from 'neverthrow';

import { takePendingGridOpen } from '@/components/live-columns/grid-thread-opener';
import { ThreadList } from '@/components/sidebar/ThreadList';
import { seedGitStatus } from '@/data/git-status/testing';
import { buildProject, withProjects } from '@/data/projects/testing';
import { buildThread, withThreadIndex } from '@/data/threads/testing';
import { useProjectStore } from '@/stores/project-store';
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
const actualLibApi = { ...(await import('@/lib/api')) };
mock.module('@/lib/api', () => ({
  ...actualLibApi,
  api: {
    ...actualLibApi.api,
    getThread: vi.fn(offline),
    getThreadEvents: vi.fn(offline),
  },
}));
const actualLibApiProjects = { ...(await import('@/lib/api/projects')) };
mock.module('@/lib/api/projects', () => ({
  ...actualLibApiProjects,
  projectsApi: {
    ...actualLibApiProjects.projectsApi,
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
}));

mock.module('@atlaskit/pragmatic-drag-and-drop/element/adapter', () => ({
  draggable: vi.fn(() => () => {}),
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

function makeThread(id: string, overrides: Partial<Thread> = {}): Thread {
  return buildThread({
    id,
    title: `Thread ${id}`,
    completedAt: '2026-01-02T00:00:00.000Z',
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
};

describe('ThreadList', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
    seedGitStatus({
      statusByBranch: {},
      threadToBranchKey: {},
    });
  });

  test('shows empty state when no visible threads exist', () => {
    useThreadStore.setState(
      withThreadIndex({
        ...seedThreads({
          p1: [makeThread('idle-1', { status: 'idle' })],
        }),
        scratchThreadIds: [],
      }),
    );

    renderWithProviders(<ThreadList {...noopHandlers} />);

    expect(screen.getByTestId('activity-no-threads')).toBeInTheDocument();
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

    expect(screen.getByTestId('thread-item-run-1')).toBeInTheDocument();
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

  test('prioritizes running threads and caps the list at ten items', () => {
    const completed = Array.from({ length: 11 }, (_, i) =>
      makeThread(`done-${i}`, {
        status: 'completed',
        title: `Done ${i}`,
        completedAt: `2026-01-${String(i + 1).padStart(2, '0')}T00:00:00.000Z`,
      }),
    );

    useThreadStore.setState(
      withThreadIndex({
        ...seedThreads({
          p1: [...completed, makeThread('run-1', { status: 'running', title: 'Running' })],
        }),
        scratchThreadIds: [],
      }),
    );

    renderWithProviders(<ThreadList {...noopHandlers} />);

    expect(screen.getByTestId('thread-item-run-1')).toBeInTheDocument();
    expect(getVisibleThreadRows()).toHaveLength(10);
    expect(screen.getByText('sidebar.viewAll')).toBeInTheDocument();
  });

  test('View all opens the thread search popup instead of the full-screen list', () => {
    const completed = Array.from({ length: 11 }, (_, i) =>
      makeThread(`done-${i}`, { status: 'completed', title: `Done ${i}` }),
    );
    useThreadStore.setState(
      withThreadIndex({ ...seedThreads({ p1: completed }), scratchThreadIds: [] }),
    );
    useUIStore.setState({ threadSearchOpen: false });
    mockNavigate.mockClear();

    renderWithProviders(<ThreadList {...noopHandlers} />);
    fireEvent.click(screen.getByText('sidebar.viewAll'));

    expect(useUIStore.getState().threadSearchOpen).toBe(true);
    expect(mockNavigate).not.toHaveBeenCalled();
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

    expect(screen.getByTestId('thread-item-scratch-1')).toBeInTheDocument();
    expect(screen.getByTestId('thread-scratch-badge-scratch-1')).toBeInTheDocument();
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
      status: 'running',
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
    const a = makeThread('t-a', { status: 'running', title: 'A' });
    const b = makeThread('t-b', { status: 'running', title: 'B' });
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
    const a = makeThread('t-a', { status: 'running', title: 'A' });
    const b = makeThread('t-b', { status: 'running', title: 'B' });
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
    const branchKey = 'p1:feature/pr';
    useThreadStore.setState(
      withThreadIndex({
        ...seedThreads({ p1: [thread] }),
        scratchThreadIds: [],
      }),
    );
    seedGitStatus({
      statusByBranch: { [branchKey]: makeStatus({ branchKey }) },
      threadToBranchKey: { [thread.id]: branchKey },
    });

    renderWithProviders(<ThreadList {...noopHandlers} />);

    expect(screen.queryByTestId(`thread-pr-badge-${thread.id}`)).not.toBeInTheDocument();

    act(() => {
      seedGitStatus({
        statusByBranch: {
          [branchKey]: makeStatus({
            branchKey,
            prNumber: 52,
            prState: 'OPEN',
            prUrl: 'https://github.com/example/repo/pull/52',
          }),
        },
        threadToBranchKey: { [thread.id]: branchKey },
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId(`thread-pr-badge-${thread.id}`)).toHaveTextContent('#52');
    });
  });

  test('uses server-provided branch key mapping for Activity PR badges', async () => {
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
    seedGitStatus({
      statusByBranch: {
        [branchKey]: makeStatus({
          branchKey,
          prNumber: 67,
          prState: 'OPEN',
          prUrl: 'https://github.com/example/repo/pull/67',
        }),
      },
      threadToBranchKey: { [thread.id]: branchKey },
    });

    renderWithProviders(<ThreadList {...noopHandlers} />);

    await waitFor(() => {
      expect(screen.getByTestId(`thread-pr-badge-${thread.id}`)).toHaveTextContent('#67');
    });
  });
});
