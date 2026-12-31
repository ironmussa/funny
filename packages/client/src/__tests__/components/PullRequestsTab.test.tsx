import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import type {
  CICheck,
  GitHubPR,
  GitStatusInfo,
  PRDetail,
  Thread,
  ThreadWithMessages,
} from '@funny/shared';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { expectInstance } from '../helpers/builders-components';
import { mockT } from '../helpers/mock-i18n';
import { renderWithProviders } from '../helpers/render';

const apiMock = (() => ({
  githubStatus: vi.fn(),
  githubPRFilterOptions: vi.fn(),
  githubPRs: vi.fn(),
  githubPRsSearch: vi.fn(),
  githubBulkPRs: vi.fn(),
}))();
const githubApiMock = (() => ({
  githubPRDetail: vi.fn(),
}))();

const gitApiMock = { projectGetRemoteUrl: vi.fn() };
mock.module('@/lib/api/git', () => ({ gitApi: gitApiMock }));

const logError = (() => vi.fn())();
mock.module('@/lib/client-logger', () => ({
  isClientLogLevelEnabled: () => false,
  createClientLogger: () => ({ error: logError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));
mock.module('@/lib/api', () => ({
  api: apiMock,
}));
mock.module('@/lib/api/github', () => ({
  githubApi: githubApiMock,
}));

mock.module('@/components/PinnedPRCard', () => ({
  PinnedPRCard: ({ pr }: { pr: GitHubPR }) => <div data-testid={`pinned-pr-${pr.number}`} />,
}));

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: mockT,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const { PullRequestsTab } = await import('@/components/PullRequestsTab');
const { createDataLayer } = await import('@/data/data-layer');
const { readThreadGitStatus } = await import('@/data/git/read');
const { seedGitStatus } = await import('@/data/git/testing');
const { seedProjectCurrentBranches, withProjects } = await import('@/data/projects/testing');
const { replaceDataLayer } = await import('@/data/runtime');
const { buildThreadWithMessages, withThreadIndex } = await import('@/data/threads/testing');
const { useProjectStore } = await import('@/stores/project-store');
const { ThreadProvider } = await import('@/stores/thread-context');
const { useThreadStore } = await import('@/stores/thread-store');

function makeThread(overrides: Partial<Thread> = {}): ThreadWithMessages {
  return buildThreadWithMessages({
    id: 'thread-pr',
    projectId: 'project-1',
    title: 'PR branch thread',
    branch: 'feature/pr-branch',
    baseBranch: 'qa',
    provider: 'codex',
    createdAt: '2026-01-01T00:00:00.000Z',
    completedAt: '2026-01-01T00:01:00.000Z',
    ...overrides,
  });
}

function makeStatus(overrides: Partial<GitStatusInfo> = {}): GitStatusInfo {
  return {
    threadId: 'thread-pr',
    branchKey: 'project-1:feature/pr-branch',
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

function makePR(overrides: Partial<GitHubPR> = {}): GitHubPR {
  return {
    number: 51,
    title: 'fix(core): throttle public auth token endpoints',
    body: null,
    state: 'open',
    html_url: 'https://github.com/acme/repo/pull/51',
    user: {
      login: 'argenisleon',
      avatar_url: 'https://example.test/avatar.png',
    },
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:01:00.000Z',
    head: { ref: 'feature/pr-branch', label: 'acme:feature/pr-branch' },
    base: { ref: 'qa', label: 'acme:qa' },
    commits: 2,
    draft: false,
    labels: [],
    merged_at: null,
    ...overrides,
  };
}

const ciCheck = (id: number, status: CICheck['status'], conclusion: CICheck['conclusion']) => ({
  id,
  name: `check-${id}`,
  status,
  conclusion,
  html_url: null,
  started_at: null,
  completed_at: null,
  app_name: 'GitHub Actions',
});

/** One check passed, one runs, one waits in the queue. */
const CI_IN_FLIGHT: CICheck[] = [
  ciCheck(1, 'completed', 'success'),
  ciCheck(2, 'in_progress', null),
  ciCheck(3, 'queued', null),
];

function makeDetail(overrides: Partial<PRDetail> = {}): PRDetail {
  return {
    number: 51,
    title: 'fix(core): throttle public auth token endpoints',
    body: '',
    state: 'open',
    draft: false,
    merged: false,
    mergeable_state: 'mergeable',
    html_url: 'https://github.com/acme/repo/pull/51',
    additions: 103,
    deletions: 37,
    changed_files: 2,
    commits: 2,
    head: { ref: 'feature/pr-branch', sha: 'abc123' },
    base: { ref: 'qa' },
    user: {
      login: 'argenisleon',
      avatar_url: 'https://example.test/avatar.png',
    },
    review_decision: null,
    checks: [],
    checks_passed: 0,
    checks_failed: 0,
    checks_pending: 0,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:01:00.000Z',
    ...overrides,
  };
}

describe('PullRequestsTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gitApiMock.projectGetRemoteUrl.mockReturnValue(
      okAsync({ remoteUrl: 'https://github.com/acme/repo' }),
    );
    replaceDataLayer(createDataLayer({ userId: null }));
    apiMock.githubStatus.mockReturnValue(okAsync({ connected: true, login: 'argenisleon' }));
    apiMock.githubPRFilterOptions.mockReturnValue(okAsync({ labels: [], users: [] }));
    apiMock.githubPRsSearch.mockReturnValue(okAsync({ prs: [], hasMore: false }));
    githubApiMock.githubPRDetail.mockImplementation((_projectId: string, prNumber: number) =>
      okAsync(
        makeDetail({
          number: prNumber,
          html_url: `https://github.com/acme/repo/pull/${prNumber}`,
          head: {
            ref: prNumber === 52 ? 'other-branch' : 'feature/pr-branch',
            sha: 'abc123',
          },
          checks: prNumber === 52 ? CI_IN_FLIGHT : [],
        }),
      ),
    );

    const thread = makeThread();
    seedProjectCurrentBranches({ 'project-1': 'qa' });
    useProjectStore.setState(
      withProjects({
        projects: [
          {
            id: 'project-1',
            name: 'goliiive-v2',
            path: '/repo',
            color: '#14b8a6',
            userId: 'user-1',
            sortOrder: 0,
            defaultBranch: 'qa',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
        selectedProjectId: 'project-1',
        initialized: true,
      }),
    );
    useThreadStore.setState(
      withThreadIndex({
        threadDataById: { [thread.id]: thread },
        threadsById: { [thread.id]: thread },
        threadIdsByProject: { 'project-1': [thread.id] },
        selectedThreadId: thread.id,
        activeThread: thread,
      }),
    );
    seedGitStatus([[thread, makeStatus()]]);
  });

  test('does not log a request cancelled on unmount', async () => {
    gitApiMock.projectGetRemoteUrl.mockReturnValue(
      okAsync({ remoteUrl: 'https://github.com/acme/repo' }),
    );
    let reject!: (error: Error) => void;
    const pending = ResultAsync.fromPromise(
      new Promise<never>((_resolve, fail) => {
        reject = fail;
      }),
      () => ({ message: 'Request aborted' }),
    );
    apiMock.githubPRs.mockReturnValue(pending);
    const view = renderWithProviders(<PullRequestsTab visible />);
    await waitFor(() => expect(apiMock.githubPRs).toHaveBeenCalled());
    const signal = expectInstance(apiMock.githubPRs.mock.calls[0][2], AbortSignal);
    view.unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => {
      reject(new Error('Request aborted'));
      await pending;
    });
    expect(logError).not.toHaveBeenCalled();
  });

  test('still logs a real request failure', async () => {
    gitApiMock.projectGetRemoteUrl.mockReturnValue(
      okAsync({ remoteUrl: 'https://github.com/acme/repo' }),
    );
    apiMock.githubPRs.mockReturnValue(errAsync({ message: 'Runner unavailable' }));
    renderWithProviders(<PullRequestsTab visible />);
    await waitFor(() =>
      expect(logError).toHaveBeenCalledWith(
        'failed to load pull requests',
        expect.objectContaining({ error: 'Runner unavailable' }),
      ),
    );
  });

  test('skips GitHub queries without a remote and recovers after checking again', async () => {
    gitApiMock.projectGetRemoteUrl.mockReturnValueOnce(okAsync({ remoteUrl: null }));
    apiMock.githubPRs.mockReturnValue(
      okAsync({ prs: [], hasMore: false, owner: 'acme', repo: 'repo' }),
    );
    const view = renderWithProviders(<PullRequestsTab visible />);
    expect(await screen.findByTestId('github-remote-unavailable')).toBeInTheDocument();
    expect(apiMock.githubPRs).not.toHaveBeenCalled();
    expect(apiMock.githubPRFilterOptions).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(apiMock.githubPRs).toHaveBeenCalled());
    const signal = expectInstance(apiMock.githubPRs.mock.calls[0][2], AbortSignal);
    view.unmount();
    expect(signal.aborted).toBe(true);
  });

  test('syncs the current-branch PR into git status so Activity can show its badge', async () => {
    apiMock.githubPRs.mockReturnValue(
      okAsync({ prs: [makePR()], hasMore: false, owner: 'acme', repo: 'repo' }),
    );

    renderWithProviders(
      <ThreadProvider threadId="thread-pr">
        <PullRequestsTab visible />
      </ThreadProvider>,
    );

    await waitFor(() => {
      expect(readThreadGitStatus('thread-pr')?.prNumber).toBe(51);
    });
  });

  test('the search row narrows the loaded pull requests without asking GitHub again', async () => {
    apiMock.githubPRs.mockReturnValue(
      okAsync({
        prs: [
          makePR({ title: 'feat: gemini provider' }),
          makePR({
            number: 52,
            title: 'docs: readme',
            html_url: 'https://github.com/acme/repo/pull/52',
            head: { ref: 'other-branch', label: 'acme:other-branch' },
          }),
        ],
        hasMore: false,
        owner: 'acme',
        repo: 'repo',
      }),
    );
    renderWithProviders(
      <ThreadProvider threadId="thread-pr">
        <PullRequestsTab visible />
      </ThreadProvider>,
    );
    expect(await screen.findByTestId('pr-item-52')).toBeInTheDocument();
    const calls = apiMock.githubPRs.mock.calls.length;

    fireEvent.change(screen.getByTestId('prs-search-input'), { target: { value: 'readm' } });
    expect(screen.getByTestId('pr-item-52')).toBeInTheDocument();
    expect(screen.getAllByTestId(/^pr-item-\d+$/)).toHaveLength(1);
    expect(screen.getByTestId('prs-search-count')).toHaveTextContent('1/2');

    fireEvent.change(screen.getByTestId('prs-search-input'), {
      target: { value: 'nothing-like-this' },
    });
    expect(await screen.findByText('No pull requests match these filters')).toBeInTheDocument();
    expect(apiMock.githubPRs.mock.calls.length).toBe(calls);
    expect(apiMock.githubPRsSearch).not.toHaveBeenCalled();
  });

  test('selecting pull requests swaps the filters for GitHub-style bulk actions', async () => {
    apiMock.githubPRFilterOptions.mockReturnValue(
      okAsync({
        labels: [{ name: 'bug', color: 'ff0000' }],
        users: [{ login: 'octo', avatar_url: '' }],
      }),
    );
    apiMock.githubPRs.mockReturnValue(
      okAsync({
        prs: [
          makePR(),
          makePR({
            number: 52,
            html_url: 'https://github.com/acme/repo/pull/52',
            head: { ref: 'other-branch', label: 'acme:other-branch' },
          }),
        ],
        hasMore: false,
        owner: 'acme',
        repo: 'repo',
      }),
    );
    apiMock.githubBulkPRs.mockReturnValue(okAsync({ updated: [51, 52], failed: [] }));
    renderWithProviders(
      <ThreadProvider threadId="thread-pr">
        <PullRequestsTab visible />
      </ThreadProvider>,
    );
    await screen.findByTestId('pr-item-52');
    expect(screen.queryByTestId('prs-selection-bar')).toBeNull();

    fireEvent.click(screen.getByTestId('pr-select-52'));
    const bar = screen.getByTestId('prs-selection-bar');
    // In the filters' place, beside the only text that says how many are selected.
    expect(screen.queryByTestId('prs-filter-bar')).toBeNull();
    expect(screen.getByTestId('prs-controls')).toContainElement(bar);
    expect(screen.getByTestId('prs-selection-count')).toHaveTextContent(/^1\/2/);
    expect(bar).not.toHaveTextContent('selected');
    expect(screen.getByTestId('prs-select-all')).toHaveAttribute('aria-checked', 'mixed');

    fireEvent.click(screen.getByTestId('prs-select-all'));
    expect(screen.getByTestId('prs-select-all')).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(screen.getByTestId('prs-bulk-mark-as'));
    fireEvent.click(await screen.findByTestId('prs-bulk-close'));
    await waitFor(() =>
      expect(apiMock.githubBulkPRs).toHaveBeenCalledWith(
        'project-1',
        expect.arrayContaining([51, 52]),
        { kind: 'close' },
      ),
    );
    // GitHub answered: the selection is cleared and the filters come back.
    await waitFor(() => expect(screen.queryByTestId('prs-selection-bar')).toBeNull());
  });

  test('loads open pull requests by default without branch toolbar controls', async () => {
    apiMock.githubPRs.mockReturnValue(
      okAsync({
        prs: [
          makePR(),
          makePR({
            number: 52,
            html_url: 'https://github.com/acme/repo/pull/52',
            head: { ref: 'other-branch', label: 'acme:other-branch' },
            commits: undefined,
            last_commit: {
              sha: 'abc123',
              message: 'fix: handle edge case',
              author: { login: 'alice', avatar_url: 'https://example.test/alice.png' },
              author_name: 'Raw Author',
              date: '2026-01-01T00:01:00.000Z',
            },
          }),
        ],
        hasMore: false,
        owner: 'acme',
        repo: 'repo',
      }),
    );

    renderWithProviders(
      <ThreadProvider threadId="thread-pr">
        <PullRequestsTab visible />
      </ThreadProvider>,
    );

    await waitFor(() => {
      expect(apiMock.githubPRs).toHaveBeenCalledWith(
        'project-1',
        expect.objectContaining({ state: 'open' }),
        expect.any(AbortSignal),
      );
    });
    expect(screen.queryByTestId('prs-toggle-view-all')).not.toBeInTheDocument();
    expect(screen.queryByTestId('prs-branch-focus-indicator')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('prs-filters'));
    expect(await screen.findByTestId('prs-state-trigger-value')).toHaveTextContent('Open');
    fireEvent.keyDown(screen.getByTestId('prs-filters-menu'), { key: 'Escape' });
    // The list renders when the query resolves, after the request is made.
    expect(await screen.findByText('Last commit by')).toBeInTheDocument();
    expect(screen.getByText('alice')).toBeInTheDocument();
    // The list row leaves out the "wants to merge … into … from …" line.
    expect(screen.queryByText(/wants to merge/)).not.toBeInTheDocument();
    // The last update shows in the row's ⋮ slot, not in the meta line.
    expect(screen.getByTestId('pr-meta-52')).not.toHaveTextContent('Updated');
    expect(screen.getByTestId('pr-menu-52')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId('pr-status-52')).toHaveTextContent('Ready to merge');
    });
    // The CI line: checks done out of the total, running and queued, as text, not chips.
    // (the test's t() leaves the numbers as placeholders; pr-ci-summary.test.ts counts them)
    expect(screen.getByTestId('pr-ci-status')).toHaveTextContent(/^CI .*running.*queued$/);
    // The list row leaves out the diff stats (files, lines added and deleted).
    expect(screen.getByTestId('pr-status-52')).not.toHaveTextContent('+103');
    expect(screen.getByTestId('pr-status-52')).not.toHaveTextContent('-37');
    expect(screen.queryByTestId('pr-diff-link-52')).not.toBeInTheDocument();

    // Refresh and the GitHub link are on the search line, not in the scrolling filters.
    const filters = screen.getByTestId('prs-filter-bar');
    expect(filters).toHaveClass('min-w-0', 'overflow-x-auto');
    // The filters share the line of the select-all checkbox, which comes first.
    const controls = screen.getByTestId('prs-controls');
    const selectAll = screen.getByTestId('prs-select-all');
    expect(controls).toContainElement(filters);
    expect(controls).toContainElement(selectAll);
    expect(
      selectAll.compareDocumentPosition(filters) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(controls).not.toContainElement(screen.getByTestId('prs-refresh'));
    // Refresh comes first on the search line, before the search box.
    expect(
      screen
        .getByTestId('prs-refresh')
        .compareDocumentPosition(screen.getByTestId('prs-search-input')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId('prs-open-github')).toHaveAttribute(
        'href',
        'https://github.com/acme/repo/pulls',
      );
    });
    expect(filters).not.toContainElement(screen.getByTestId('prs-open-github'));
  });
});
