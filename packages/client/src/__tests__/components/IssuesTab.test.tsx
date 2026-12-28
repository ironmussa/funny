import {
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
  vi,
  type Mock,
  mock,
} from 'bun:test';

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { useGridThreadOpener } from '@/components/live-columns/grid-thread-opener';
import { buildFactoryRun } from '@/data/factory/testing';
import type { FactoryRun, FactorySettings } from '@/lib/api/factory';
import { useProjectStore } from '@/stores/project-store';
import { useUIStore } from '@/stores/ui-store';

import { expectInstance } from '../helpers/builders-components';
import { installTestDataLayer } from '../helpers/data-layer-harness';
import { mockT } from '../helpers/mock-i18n';
import { flushAsyncUpdates, renderWithProviders } from '../helpers/render';

// These tests render the whole tab and its dialogs; under the full parallel suite
// (pre-push) a different one ran a little past the 5 s default on each run.
setDefaultTimeout(15_000);

const apiMock = (() => ({
  githubIssuesEnriched: vi.fn(),
  githubIssueTimeline: vi.fn(),
  githubDeleteIssues: vi.fn(),
  githubBulkIssues: vi.fn(),
  githubAddIssueLabels: vi.fn(),
}))();
const gitApiMock = { projectGetRemoteUrl: vi.fn() };
mock.module('@/lib/api/git', () => ({ gitApi: gitApiMock }));

const logError = (() => vi.fn())();
mock.module('@/lib/client-logger', () => ({
  isClientLogLevelEnabled: () => false,
  createClientLogger: () => ({ error: logError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));
mock.module('@/lib/api', () => ({ api: apiMock }));

// The caller's issue factory (change factory-manual-queue): none by default.
interface FactoryMocks {
  settings: FactorySettings | null;
  settingsFailed: boolean;
  runs: FactoryRun[];
  blockers: Array<{ issue: number; blockers: Array<{ issue: number; inFactory: boolean }> }>;
  canSteer: boolean;
  send: Mock<(...args: any[]) => unknown>;
  control: Mock<(...args: any[]) => unknown>;
  retry: Mock<(...args: any[]) => Promise<void>>;
}

const factory = ((): FactoryMocks => ({
  settings: null,
  settingsFailed: false,
  runs: [],
  blockers: [],
  canSteer: true,
  send: vi.fn(),
  control: vi.fn(),
  retry: vi.fn(),
}))();
mock.module('@/data/factory/hooks', () => ({
  useFactorySettings: () => factory.settings,
  useFactorySettingsFailed: () => factory.settingsFailed,
  useFactoryRuns: () => factory.runs,
  useFactoryFlows: () => [
    { name: 'issue-to-merge', source: 'built-in' },
    { name: 'issue-to-pr', source: 'built-in' },
  ],
  useFactoryBlockers: () => factory.blockers,
  useFactoryLanes: () => [
    {
      id: 'l1',
      name: 'payments',
      label: 'lane:payments',
      branch: 'lane/payments',
      state: 'active',
    },
    { id: 'l2', name: 'old', label: 'lane:old', branch: 'lane/old', state: 'finished' },
  ],
}));
const saveSettings = vi.fn((..._args: unknown[]) => okAsync(null));
mock.module('@/data/factory/actions', () => ({
  saveFactorySettings: (...args: unknown[]) => saveSettings(...args),
  sendIssuesToFactory: (...args: unknown[]) => factory.send(...args),
  approveFactoryMerge: () => okAsync(null),
  setFactoryRunChangeKind: () => ({ orTee: () => undefined }),
  setFactoryRunLintCleanup: () => ({ orTee: () => undefined }),
  markFactoryRunDone: () => ({ orTee: () => undefined }),
  controlFactoryRun: (...args: unknown[]) => factory.control(...args),
  retryFactorySettings: (...args: unknown[]) => factory.retry(...args),
}));
// What the filter dropdowns offer; the request itself is the runner's.
const filterOptions = {
  labels: [{ name: 'ENV · PROD', color: '1d76db' }],
  users: [{ login: 'octo', avatar_url: '' }],
  milestones: [],
  types: [{ name: 'Bug', color: 'RED' }],
  projects: [],
};
mock.module('@/data/issue-filters/hooks', () => ({
  useIssueFilterOptions: () => ({ options: filterOptions, loading: false }),
}));
const EMPTY_BRANCHES = {
  branches: [] as string[],
  remoteBranches: [] as string[],
  defaultBranch: null,
  currentBranch: null,
};
const actualBranches = { ...(await import('@/data/projects/branches')) };
// The send dialog's branch picker reads the branches from the data layer: answer them at once.
mock.module('@/data/projects/branches', () => ({
  ...actualBranches,
  projectBranchesQuery: (projectId: string) => ({
    queryKey: ['test-project-branches', projectId],
    queryFn: async () => EMPTY_BRANCHES,
    initialData: EMPTY_BRANCHES,
    staleTime: Infinity,
  }),
}));
const actualProjectHooks = { ...(await import('@/data/projects/hooks')) };
mock.module('@/data/projects/hooks', () => ({
  ...actualProjectHooks,
  useCanSteerProject: () => factory.canSteer,
}));
/** `mockT`, plus `{{var}}` interpolation for a fallback given with its values. */
const t = (
  key: string,
  fallback?: string | Record<string, unknown>,
  vars?: Record<string, unknown>,
) =>
  typeof fallback === 'string' && vars
    ? fallback.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(vars[name] ?? ''))
    : mockT(key, fallback);
mock.module('react-i18next', () => ({
  useTranslation: () => ({ t, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

// Imported after the mocks, which bun does not hoist (IssuesTab creates its logger at import time).
const { IssuesTab } = await import('@/components/IssuesTab');

describe('IssuesTab remote checks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installTestDataLayer();
    useProjectStore.setState({ selectedProjectId: 'project-1' });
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
    apiMock.githubIssuesEnriched.mockReturnValue(pending);
    const view = renderWithProviders(<IssuesTab visible />);
    await waitFor(() => expect(apiMock.githubIssuesEnriched).toHaveBeenCalled());
    const signal = expectInstance(apiMock.githubIssuesEnriched.mock.calls[0][2], AbortSignal);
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
    apiMock.githubIssuesEnriched.mockReturnValue(errAsync({ message: 'Runner unavailable' }));
    renderWithProviders(<IssuesTab visible />);
    await waitFor(() =>
      expect(logError).toHaveBeenCalledWith(
        'failed to load issues',
        expect.objectContaining({ error: 'Runner unavailable' }),
      ),
    );
  });

  test('skips issue queries for a local-only repository', async () => {
    gitApiMock.projectGetRemoteUrl.mockReturnValue(okAsync({ remoteUrl: null }));
    renderWithProviders(<IssuesTab visible />);
    await screen.findByTestId('github-remote-unavailable');
    expect(apiMock.githubIssuesEnriched).not.toHaveBeenCalled();
  });

  test('renders issues for a configured repository and cancels on unmount', async () => {
    gitApiMock.projectGetRemoteUrl.mockReturnValue(
      okAsync({ remoteUrl: 'https://github.com/acme/repo' }),
    );
    apiMock.githubIssuesEnriched.mockReturnValue(
      okAsync({
        owner: 'acme',
        repo: 'repo',
        hasMore: false,
        issues: [
          {
            number: 1,
            title: 'Fix connection',
            body: 'Details',
            state: 'open',
            html_url: 'https://github.com/acme/repo/issues/1',
            labels: [],
            comments: 0,
            created_at: '2026-01-01T00:00:00Z',
          },
        ],
      }),
    );
    const view = renderWithProviders(<IssuesTab visible />);
    expect(await screen.findByTestId('issue-item-1')).toHaveTextContent('Fix connection');
    // The issue chip's arrow links to the issue on GitHub.
    const githubLink = screen.getByTestId('issue-number-1-external');
    expect(githubLink).toHaveAttribute('href', 'https://github.com/acme/repo/issues/1');
    expect(githubLink).toHaveAttribute('target', '_blank');
    await waitFor(() => expect(apiMock.githubIssuesEnriched).toHaveBeenCalled());
    const signal = expectInstance(apiMock.githubIssuesEnriched.mock.calls[0][2], AbortSignal);
    view.unmount();
    expect(signal.aborted).toBe(true);
  });

  test('shows who an issue is assigned to, apart from its author', async () => {
    gitApiMock.projectGetRemoteUrl.mockReturnValue(
      okAsync({ remoteUrl: 'https://github.com/acme/repo' }),
    );
    const issue = (number: number, assignees: string[]) => ({
      number,
      title: `Issue ${number}`,
      body: '',
      state: 'open',
      html_url: `https://github.com/acme/repo/issues/${number}`,
      labels: [],
      user: { login: 'argenis', avatar_url: '' },
      assignees: assignees.map((login) => ({ login, avatar_url: '' })),
      created_at: '2026-01-01T00:00:00Z',
    });
    apiMock.githubIssuesEnriched.mockReturnValue(
      okAsync({
        owner: 'acme',
        repo: 'repo',
        hasMore: false,
        issues: [issue(17, ['juan']), issue(18, []), issue(19, ['a', 'b', 'c', 'd', 'e'])],
      }),
    );
    renderWithProviders(<IssuesTab visible />);
    const juan = await screen.findByTestId('issue-assignee-17-juan');
    expect(juan).toHaveAttribute('href', 'https://github.com/juan');
    expect(screen.queryByTestId('issue-assignees-18')).toBeNull();
    expect(screen.getByTestId('issue-assignees-19')).toHaveTextContent('ABC+2');
  });

  test('clicking an issue title opens the detail dialog with its comments', async () => {
    gitApiMock.projectGetRemoteUrl.mockReturnValue(
      okAsync({ remoteUrl: 'https://github.com/acme/repo' }),
    );
    apiMock.githubIssuesEnriched.mockReturnValue(
      okAsync({
        owner: 'acme',
        repo: 'repo',
        hasMore: false,
        issues: [
          {
            number: 7,
            title: 'Crash on start',
            body: 'Stack trace here',
            state: 'open',
            html_url: 'https://github.com/acme/repo/issues/7',
            labels: [],
            comments: 1,
            created_at: '2026-01-01T00:00:00Z',
            user: { login: 'octo', avatar_url: '' },
            linkedBranch: null,
            linkedPR: null,
            suggestedBranchName: 'issue-7-crash-on-start',
          },
        ],
      }),
    );
    apiMock.githubIssueTimeline.mockReturnValue(
      okAsync({
        items: [
          {
            type: 'comment',
            comment: {
              id: 99,
              author: 'reviewer',
              author_avatar_url: '',
              author_association: 'MEMBER',
              body: 'I can reproduce it',
              created_at: '2026-01-02T00:00:00Z',
              updated_at: '2026-01-02T00:00:00Z',
              html_url: '',
              reactions: { total: 0 },
            },
          },
        ],
      }),
    );
    renderWithProviders(<IssuesTab visible />);
    fireEvent.click(await screen.findByTestId('issue-title-7'));

    expect(await screen.findByTestId('issue-detail-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('issue-detail-title')).toHaveTextContent('Crash on start');
    expect(await screen.findByTestId('issue-detail-comment-99')).toBeInTheDocument();
    expect(apiMock.githubIssueTimeline).toHaveBeenCalledWith('project-1', 7);
    // The first dialog open loads MarkdownBody cold, which can pass 5 s when the
    // pre-push runs many test files in parallel.
  }, 15_000);

  test('lays the row out as on GitHub: labels after the title, then number, author and age; the funny chips below', async () => {
    gitApiMock.projectGetRemoteUrl.mockReturnValue(
      okAsync({ remoteUrl: 'https://github.com/acme/repo' }),
    );
    apiMock.githubIssuesEnriched.mockReturnValue(
      okAsync({
        owner: 'acme',
        repo: 'repo',
        hasMore: false,
        issues: [
          {
            number: 8,
            title: 'Trim names',
            body: '',
            state: 'open',
            html_url: 'https://github.com/acme/repo/issues/8',
            labels: [{ name: 'ready-for-agent', color: '0e8a16' }],
            comments: 3,
            created_at: '2026-01-01T00:00:00Z',
            user: { login: 'octo', avatar_url: '' },
            linkedBranch: 'factory/issue-8',
            linkedPR: { number: 33, state: 'open', url: 'https://github.com/acme/repo/pull/33' },
            suggestedBranchName: 'issue-8-trim-names',
          },
        ],
      }),
    );
    renderWithProviders(<IssuesTab visible />);

    const links = await screen.findByTestId('issue-links-8');
    const tags = screen.getByTestId('issue-tags-8');
    const branch = within(links).getByTestId('issue-linked-branch-8');
    // A branch name is a literal identifier: monospace, like every branch chip.
    expect(branch).toHaveClass('font-mono');
    expect(links).toHaveTextContent('#33');
    expect(within(links).queryByTestId('issue-label-8-ready-for-agent')).toBeNull();
    const label = within(tags).getByTestId('issue-label-8-ready-for-agent');
    // A label goes without the tag icon, as on GitHub.
    expect(label.querySelector('svg')).toBeNull();
    expect(within(tags).queryByTestId('issue-linked-branch-8')).toBeNull();
    // On the date's line, right after it and spaced apart; not on the title's line.
    expect(screen.getByTestId('issue-title-8').parentElement).not.toContainElement(tags);
    const meta = screen.getByTestId('issue-meta-8');
    expect(meta).toContainElement(tags);
    expect(tags).not.toHaveClass('ml-auto');
    expect(tags).toHaveClass('flex', 'gap-1');
    // Who opened it is the author chip, linking to their GitHub profile.
    expect(meta).toHaveTextContent(/octo\s*opened \S+ ago\s*ready-for-agent$/);
    const author = within(meta).getByTestId('issue-author-8');
    expect(author).toHaveAttribute('data-variant', 'badge');
    expect(author).toHaveTextContent('octo');
    expect(author).toHaveAttribute('href', 'https://github.com/octo');
    expect(author).toHaveAttribute('target', '_blank');
    // The number is the issue chip and opens the title; its arrow links to GitHub.
    const number = screen.getByTestId('issue-number-8');
    expect(meta).not.toContainElement(number);
    expect(screen.getByTestId('issue-title-8').parentElement).toContainElement(number);
    expect(number).toHaveTextContent('#8');
    expect(screen.getByTestId('issue-number-8-external')).toHaveAttribute(
      'href',
      'https://github.com/acme/repo/issues/8',
    );
    // The row shows no comment counter, even for an issue with comments.
    expect(screen.queryByTestId('issue-comments-8')).toBeNull();
  });
});

const issue = (number: number, state: 'open' | 'closed' = 'open') => ({
  number,
  title: `Issue ${number}`,
  body: '',
  state,
  html_url: `https://github.com/acme/repo/issues/${number}`,
  labels: [],
  comments: 0,
  created_at: '2026-01-01T00:00:00Z',
});

const factorySettings = (over: Partial<FactorySettings> = {}): FactorySettings => ({
  projectId: 'project-1',
  enabled: true,
  mode: 'manual',
  label: 'ready-for-agent',
  flowName: 'issue-to-merge',
  maxConcurrent: 2,
  usageHoldPercent: 90,
  autoMerge: 'low_risk',
  sensitivePaths: [],
  sizeGateEnabled: false,
  maxLowRiskLines: 400,
  approvalAdjustMaxLines: 0,
  sizeIgnoredPaths: [],
  overlapIgnoredPaths: [],
  stageLimits: {},
  stepOverrides: {},
  stageAgents: {},
  batch: { size: 5, waitSeconds: 60 },
  dependencies: 'wait',
  tooBig: 'ask',
  commitSpecPath: '',
  holdPathsAwaitingApproval: false,
  prComments: false,
  prCommentBots: [],
  prCommentsSince: null,
  baseBranch: '',
  laneLabelPrefix: 'lane:',
  laneBranchPrefix: 'lane/',
  laneFinishBranch: '',
  blockedReason: null,
  updatedAt: '2026-11-16T00:00:00.000Z',
  ...over,
});

const factoryRun = (over: Partial<FactoryRun>): FactoryRun =>
  buildFactoryRun({
    id: 'r1',
    state: 'working',
    currentStep: 'implement',
    threadIds: ['t1'],
    startedAt: '2026-11-16T00:00:00.000Z',
    completedAt: null,
    source: 'manual',
    ...over,
  });

describe('IssuesTab filters', () => {
  beforeEach(() => {
    // The dropdowns' command list scrolls the active option into view; happy-dom has no scrolling.
    Element.prototype.scrollIntoView ??= () => {};
    vi.clearAllMocks();
    installTestDataLayer();
    useProjectStore.setState({ selectedProjectId: 'project-1' });
    gitApiMock.projectGetRemoteUrl.mockReturnValue(
      okAsync({ remoteUrl: 'https://github.com/acme/repo' }),
    );
    apiMock.githubIssuesEnriched.mockReturnValue(
      okAsync({ owner: 'acme', repo: 'repo', hasMore: false, issues: [] }),
    );
  });

  test('a picked label and type reload the list with them; Clear drops them', async () => {
    renderWithProviders(<IssuesTab visible />);
    await waitFor(() => expect(apiMock.githubIssuesEnriched).toHaveBeenCalled());
    const lastParams = () => apiMock.githubIssuesEnriched.mock.calls.at(-1)?.[1];
    expect(lastParams()).toMatchObject({ state: 'open', labels: [], types: [] });

    fireEvent.click(screen.getByTestId('issues-filters'));
    fireEvent.click(await screen.findByTestId('issues-filter-labels'));
    fireEvent.click(await screen.findByTestId('issues-filter-labels-option-ENV · PROD'));
    await waitFor(() => expect(lastParams()).toMatchObject({ labels: ['ENV · PROD'] }));
    // A filter that matches nothing says so, not that the repository has no issues.
    expect(await screen.findByText('No issues match these filters')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('issues-filter-types'));
    fireEvent.click(await screen.findByTestId('issues-filter-types-option-Bug'));
    await waitFor(() =>
      expect(lastParams()).toMatchObject({ labels: ['ENV · PROD'], types: ['Bug'] }),
    );

    fireEvent.click(screen.getByTestId('issues-filter-clear'));
    await waitFor(() => expect(lastParams()).toMatchObject({ labels: [], types: [] }));
    // The list without filters lands before the test ends.
    await flushAsyncUpdates();
  });

  test('typing filters the loaded issues by part of a word; Enter asks GitHub; Clear empties it', async () => {
    apiMock.githubIssuesEnriched.mockReturnValue(
      okAsync({
        owner: 'acme',
        repo: 'repo',
        hasMore: false,
        issues: [
          { ...issue(4), title: 'Gemini: support thinking effort' },
          { ...issue(8), title: 'Context usage not shown with Cursor' },
        ],
      }),
    );
    renderWithProviders(<IssuesTab visible />);
    await screen.findByTestId('issue-item-4');
    const calls = () => apiMock.githubIssuesEnriched.mock.calls.length;
    const lastParams = () => apiMock.githubIssuesEnriched.mock.calls.at(-1)?.[1];
    const before = calls();

    // Part of a word, which GitHub's search would not find: filtered here, at once.
    fireEvent.change(screen.getByTestId('issues-search-input'), { target: { value: 'gemi' } });
    expect(screen.getByTestId('issue-item-4')).toBeInTheDocument();
    expect(screen.queryByTestId('issue-item-8')).toBeNull();
    expect(screen.getByTestId('issues-search-count')).toHaveTextContent('1/2');
    expect(calls()).toBe(before);
    // The typed part is marked in the title.
    expect(screen.getByTestId('issue-title-4').querySelector('mark')).toHaveTextContent('Gemi');

    // Nothing loaded matches: Enter searches every issue on GitHub.
    fireEvent.change(screen.getByTestId('issues-search-input'), { target: { value: 'deadlock' } });
    expect(
      await screen.findByText('Press Enter to search every issue on GitHub'),
    ).toBeInTheDocument();
    fireEvent.keyDown(screen.getByTestId('issues-search-input'), { key: 'Enter' });
    await waitFor(() => expect(lastParams()).toMatchObject({ search: 'deadlock' }));

    fireEvent.click(screen.getByTestId('issues-filter-clear'));
    await waitFor(() => expect(lastParams()).toMatchObject({ search: '' }));
    expect(screen.getByTestId('issues-search-input')).toHaveValue('');
    expect(await screen.findByTestId('issue-item-8')).toBeInTheDocument();
  });

  test('an issue GitHub answers twice shows once', async () => {
    // A search's first page carries the issues found by title; a later page can repeat one.
    apiMock.githubIssuesEnriched.mockReturnValue(
      okAsync({
        owner: 'acme',
        repo: 'repo',
        hasMore: false,
        issues: [issue(4), issue(8), issue(4)],
      }),
    );
    renderWithProviders(<IssuesTab visible />);
    await screen.findByTestId('issue-item-8');
    expect(screen.getAllByTestId('issue-item-4')).toHaveLength(1);
    expect(screen.getByTestId('issues-search-count')).toHaveTextContent('2');
  });

  test('clicking a label chip on a row filters by it, and clicking it again clears it', async () => {
    apiMock.githubIssuesEnriched.mockReturnValue(
      okAsync({
        owner: 'acme',
        repo: 'repo',
        hasMore: false,
        issues: [
          {
            number: 5,
            title: 'Checkout fails',
            body: '',
            state: 'open',
            html_url: 'https://github.com/acme/repo/issues/5',
            labels: [{ name: 'ENV · PROD', color: '1d76db' }],
            comments: 0,
            created_at: '2026-01-01T00:00:00Z',
          },
        ],
      }),
    );
    renderWithProviders(<IssuesTab visible />);
    const lastParams = () => apiMock.githubIssuesEnriched.mock.calls.at(-1)?.[1];
    const chip = await screen.findByTestId('issue-label-5-ENV · PROD');
    // The chip is a button, not a plain tag, and starts unpressed.
    expect(chip).toHaveAttribute('role', 'button');
    expect(chip).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(chip);
    await waitFor(() => expect(lastParams()).toMatchObject({ labels: ['ENV · PROD'] }));
    // The row is gone while the filtered list loads, then comes back with its chip pressed.
    await waitFor(() =>
      expect(screen.getByTestId('issue-label-5-ENV · PROD')).toHaveAttribute(
        'aria-pressed',
        'true',
      ),
    );

    fireEvent.click(screen.getByTestId('issue-label-5-ENV · PROD'));
    await waitFor(() => expect(lastParams()).toMatchObject({ labels: [] }));
    await waitFor(() =>
      expect(screen.getByTestId('issue-label-5-ENV · PROD')).toHaveAttribute(
        'aria-pressed',
        'false',
      ),
    );
  });
});

describe('IssuesTab and the issue factory', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installTestDataLayer();
    useProjectStore.setState({ selectedProjectId: 'project-1' });
    factory.settings = factorySettings();
    factory.settingsFailed = false;
    factory.retry.mockResolvedValue(undefined);
    factory.runs = [];
    factory.blockers = [];
    factory.canSteer = true;
    factory.send.mockImplementation((_p: string, issues: number[]) =>
      okAsync({ accepted: issues, refused: [] }),
    );
    factory.control.mockImplementation(() => okAsync({}));
    gitApiMock.projectGetRemoteUrl.mockReturnValue(
      okAsync({ remoteUrl: 'https://github.com/acme/repo' }),
    );
  });

  const showIssues = (issues: ReturnType<typeof issue>[]) => {
    apiMock.githubIssuesEnriched.mockReturnValue(
      okAsync({ owner: 'acme', repo: 'repo', hasMore: false, issues }),
    );
    renderWithProviders(<IssuesTab visible />);
  };

  /**
   * Clicks the checkbox that starts a selection. That mounts the selection bar, which asks
   * for the repository's URL: its answer lands here, not after a test that no longer waits.
   */
  const startSelection = async (testId: string) => {
    fireEvent.click(await screen.findByTestId(testId));
    await flushAsyncUpdates();
  };

  /**
   * Sends, and settles the send inside act(): outside it, React's not-wrapped-in-act
   * path under bun stalls for tens of seconds re-reading react's jsx runtime.
   */
  const confirmSend = async () => {
    fireEvent.click(screen.getByTestId('issues-factory-send'));
    await flushAsyncUpdates();
    await waitFor(() =>
      expect(screen.queryByTestId('issues-factory-dialog')).not.toBeInTheDocument(),
    );
  };

  /** Confirms the deletion and settles it, with the reload of the list it starts. */
  const confirmDelete = async () => {
    fireEvent.click(await screen.findByTestId('confirm-dialog-confirm'));
    await flushAsyncUpdates();
    await waitFor(() =>
      expect(screen.queryByTestId('confirm-dialog-confirm')).not.toBeInTheDocument(),
    );
  };

  test('without steer, issues have no checkbox', async () => {
    factory.canSteer = false;
    showIssues([issue(1)]);
    await screen.findByTestId('issue-item-1');
    expect(screen.queryByTestId('issue-select-1')).toBeNull();
  });

  test('without a factory, a selection can be deleted but not sent', async () => {
    factory.settings = null;
    showIssues([issue(1)]);
    await startSelection('issue-select-1');
    expect(screen.getByTestId('issues-selection-delete')).toBeEnabled();
    expect(screen.getByTestId('issues-selection-send-factory')).toBeDisabled();
    expect(screen.queryByTestId('issues-factory-dialog')).toBeNull();
  });

  test('a selection of only closed issues cannot be sent', async () => {
    showIssues([issue(1, 'closed')]);
    await startSelection('issue-select-1');
    expect(screen.getByTestId('issues-selection-send-factory')).toBeDisabled();
  });

  test('when the factory settings fail to load, the tab says so and retries on demand', async () => {
    factory.settings = null;
    factory.settingsFailed = true;
    showIssues([issue(1)]);
    await screen.findByTestId('issue-item-1');

    factory.retry.mockResolvedValue(undefined);
    await act(async () => {
      fireEvent.click(screen.getByTestId('issues-factory-retry'));
    });
    expect(factory.retry).toHaveBeenCalledWith('project-1');
  });

  test('without a factory the failed-load notice stays hidden', async () => {
    factory.settings = null;
    showIssues([issue(1)]);
    await screen.findByTestId('issue-item-1');
    expect(screen.queryByTestId('issues-factory-unavailable')).toBeNull();
  });

  test('selected issues are sent with the chosen flow; a closed one is not sent', async () => {
    showIssues([issue(1), issue(2), issue(3, 'closed')]);
    await startSelection('issue-select-2');
    fireEvent.click(screen.getByTestId('issue-select-1'));
    fireEvent.click(screen.getByTestId('issue-select-3'));

    fireEvent.click(screen.getByTestId('issues-selection-send-factory'));
    expect(screen.getByTestId('issues-factory-flow')).toHaveTextContent('issue-to-merge');
    await confirmSend();

    await waitFor(() =>
      expect(factory.send).toHaveBeenCalledWith('project-1', [2, 1], 'issue-to-merge', undefined),
    );
    // The sent issues leave the selection; the closed one stays, for a delete.
    expect(screen.getByTestId('issues-selection-count')).toHaveTextContent(/^1\//);
  });

  test('without a lane, the issues are sent as their labels say', async () => {
    showIssues([issue(1)]);
    await startSelection('issue-select-1');
    fireEvent.click(screen.getByTestId('issues-selection-send-factory'));
    await confirmSend();
    await waitFor(() =>
      expect(factory.send).toHaveBeenCalledWith('project-1', [1], 'issue-to-merge', undefined),
    );
    expect(apiMock.githubAddIssueLabels).not.toHaveBeenCalled();
  });

  test('an issue in the factory has no checkbox and no factory state chip', async () => {
    factory.runs = [
      factoryRun({ id: 'a', issueNumber: 1, state: 'waiting_ci' }),
      factoryRun({ id: 'b', issueNumber: 2, state: 'requested', threadIds: [], queueOrder: 4 }),
    ];
    showIssues([issue(1), issue(2), issue(3)]);

    await screen.findByTestId('issue-select-3');
    for (const n of [1, 2]) {
      expect(screen.queryByTestId(`issue-select-${n}`)).toBeNull();
      expect(screen.queryByTestId(`issue-factory-line-${n}`)).toBeNull();
      expect(screen.queryByTestId(`issue-factory-status-${n}`)).toBeNull();
    }
  });

  test('a paused factory disables the send and says why', async () => {
    factory.settings = factorySettings({ enabled: false });
    showIssues([issue(1)]);
    await startSelection('issue-select-1');
    fireEvent.click(screen.getByTestId('issues-selection-send-factory'));

    expect(screen.getByTestId('issues-factory-send')).toBeDisabled();
    expect(screen.getByTestId('issues-factory-disabled-reason')).toHaveTextContent('paused');
  });

  test('a factory that cannot work disables the send with its reason', async () => {
    factory.settings = factorySettings({ blockedReason: 'Waiting for your runner' });
    showIssues([issue(1)]);
    await startSelection('issue-select-1');
    fireEvent.click(screen.getByTestId('issues-selection-send-factory'));

    expect(screen.getByTestId('issues-factory-send')).toBeDisabled();
    expect(screen.getByTestId('issues-factory-disabled-reason')).toHaveTextContent(
      'Waiting for your runner',
    );
  });

  test('warns when a selected issue depends on one outside the factory, and still sends', async () => {
    factory.blockers = [{ issue: 2, blockers: [{ issue: 1, inFactory: false }] }];
    showIssues([issue(1), issue(2)]);
    await startSelection('issue-select-2');
    fireEvent.click(screen.getByTestId('issues-selection-send-factory'));

    expect(screen.getByTestId('issues-factory-warning')).toHaveTextContent('#1');
    expect(screen.getByTestId('issues-factory-send')).toBeEnabled();
  });

  test('a send takes at most 50 issues: past that, a checkbox adds nothing', async () => {
    showIssues(Array.from({ length: 51 }, (_, i) => issue(i + 1)));
    await startSelection('issue-select-1');
    // Select-all fills the selection to its limit in one render. A click per issue
    // renders the 51 rows 50 times, which is slow on a busy machine.
    fireEvent.click(screen.getByTestId('issues-select-all'));
    expect(screen.getByTestId('issues-selection-count')).toHaveTextContent(/^50\//);
    expect(screen.getByTestId('issue-select-51')).not.toBeChecked();
    // A checkbox can add the 50th issue.
    fireEvent.click(screen.getByTestId('issue-select-50'));
    expect(screen.getByTestId('issue-select-50')).not.toBeChecked();
    fireEvent.click(screen.getByTestId('issue-select-50'));
    expect(screen.getByTestId('issue-select-50')).toBeChecked();
    // The limit is reached: the last issue's own checkbox adds nothing.
    fireEvent.click(screen.getByTestId('issue-select-51'));

    expect(screen.getByTestId('issue-select-51')).not.toBeChecked();
    fireEvent.click(screen.getByTestId('issues-selection-send-factory'));
    expect(screen.getByTestId('issues-factory-limit')).toBeInTheDocument();
    await confirmSend();
    await waitFor(() => expect(factory.send).toHaveBeenCalled());
    expect(factory.send.mock.calls[0][1]).toHaveLength(50);
    // 51 rows: slow when the whole suite runs in parallel.
  }, 20_000);

  test('the state icon turns into the checkbox on hover; only a selected issue keeps it', async () => {
    showIssues([issue(1), issue(2)]);
    const box = (n: number) => screen.getByTestId(`issue-select-${n}`).parentElement!;
    await screen.findByTestId('issue-select-toggle-1');

    // Hidden behind the state icon until hover or focus.
    expect(box(1)).toHaveClass('opacity-0');
    expect(box(2)).toHaveClass('opacity-0');

    await startSelection('issue-select-1');

    // The selected issue keeps its checkbox; the others keep their state icon.
    expect(box(1)).toHaveClass('opacity-100');
    expect(box(2)).toHaveClass('opacity-0');
  });

  test('the filters stay on one line and scroll sideways, like the History filters', async () => {
    showIssues([issue(1)]);
    await screen.findByTestId('issue-item-1');

    const bar = screen.getByTestId('issues-filter-bar');
    expect(bar).toHaveClass('overflow-x-auto', '*:shrink-0');
    expect(bar).not.toHaveClass('flex-wrap');

    // On one line with the select-all checkbox, which comes first.
    const controls = screen.getByTestId('issues-controls');
    expect(controls).toContainElement(bar);
    const selectAll = screen.getByTestId('issues-select-all');
    expect(controls).toContainElement(selectAll);
    expect(selectAll.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(controls).not.toContainElement(screen.getByTestId('issues-refresh'));

    // The count sits beside the search box, not on that line.
    const count = screen.getByTestId('issues-search-count');
    expect(controls).not.toContainElement(count);
    expect(count).toHaveTextContent('review.toolbarCount.issues:1');
  });

  test('a selection replaces the filters above the issues with its actions', async () => {
    showIssues([issue(1)]);
    await screen.findByTestId('issue-item-1');
    expect(screen.getByTestId('issues-filter-bar')).toBeInTheDocument();

    await startSelection('issue-select-1');

    expect(screen.queryByTestId('issues-filter-bar')).toBeNull();
    const bar = screen.getByTestId('issues-selection-bar');
    // In the filters' place, beside the only text that says how many are selected.
    expect(screen.getByTestId('issues-controls')).toHaveTextContent('1/1');
    expect(bar).not.toHaveTextContent('selected');
    expect(screen.getByTestId('issues-controls')).toContainElement(bar);
    const row = screen.getByTestId('issue-item-1');
    expect(bar.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(bar).getByTestId('issues-selection-send-factory')).toBeEnabled();

    // Unchecking the last issue brings the filters back.
    fireEvent.click(screen.getByTestId('issue-select-1'));
    expect(screen.queryByTestId('issues-selection-bar')).toBeNull();
    expect(screen.getByTestId('issues-filter-bar')).toBeInTheDocument();
  });

  test('the select-all checkbox selects every selectable issue, then none', async () => {
    factory.runs = [factoryRun({ id: 'b', issueNumber: 2, state: 'waiting_ci' })];
    showIssues([issue(1), issue(2), issue(3, 'closed')]);
    await screen.findByTestId('issue-item-1');
    const selectAll = () => screen.getByTestId('issues-select-all');
    expect(selectAll()).toHaveAttribute('aria-checked', 'false');

    await startSelection('issues-select-all');
    // #2 is in the factory: it has no checkbox, so select-all leaves it out.
    expect(screen.getByTestId('issues-selection-count')).toHaveTextContent(/^2\//);
    expect(screen.getByTestId('issue-select-1')).toBeChecked();
    expect(screen.getByTestId('issue-select-3')).toBeChecked();
    expect(selectAll()).toHaveAttribute('aria-checked', 'true');
    // The count of selectable issues selected.
    expect(screen.getByTestId('issues-controls')).toHaveTextContent('2/2');

    fireEvent.click(screen.getByTestId('issue-select-3'));
    expect(selectAll()).toHaveAttribute('aria-checked', 'mixed');

    fireEvent.click(selectAll());
    expect(selectAll()).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(selectAll());
    expect(screen.queryByTestId('issues-selection-bar')).toBeNull();
    expect(selectAll()).toHaveAttribute('aria-checked', 'false');
  });

  test('without steer, there is no select-all checkbox', async () => {
    factory.canSteer = false;
    showIssues([issue(1)]);
    await screen.findByTestId('issue-item-1');
    expect(screen.queryByTestId('issues-select-all')).toBeNull();
  });

  test('selected issues are deleted after a confirmation, and the list reloads', async () => {
    apiMock.githubDeleteIssues.mockReturnValue(okAsync({ deleted: [1, 3], failed: [] }));
    showIssues([issue(1), issue(2), issue(3, 'closed')]);
    await startSelection('issue-select-1');
    fireEvent.click(screen.getByTestId('issue-select-3'));
    const loads = apiMock.githubIssuesEnriched.mock.calls.length;

    fireEvent.click(screen.getByTestId('issues-selection-delete'));
    expect(apiMock.githubDeleteIssues).not.toHaveBeenCalled();
    await confirmDelete();

    expect(apiMock.githubDeleteIssues).toHaveBeenCalledWith('project-1', [1, 3]);
    await waitFor(() => expect(screen.queryByTestId('issues-selection-bar')).toBeNull());
    expect(apiMock.githubIssuesEnriched.mock.calls.length).toBeGreaterThan(loads);
  });

  test('a selection is marked, labelled and assigned, and stays selected', async () => {
    apiMock.githubBulkIssues.mockReturnValue(okAsync({ updated: [1, 2], failed: [] }));
    showIssues([issue(1), issue(2)]);
    fireEvent.click(await screen.findByTestId('issue-select-1'));
    fireEvent.click(screen.getByTestId('issue-select-2'));
    const loads = apiMock.githubIssuesEnriched.mock.calls.length;
    const sent = () => apiMock.githubBulkIssues.mock.calls.at(-1);

    fireEvent.click(screen.getByTestId('issues-bulk-label'));
    fireEvent.click(await screen.findByTestId('issues-bulk-label-option-ENV · PROD'));
    expect(sent()).toEqual(['project-1', [1, 2], { kind: 'add-labels', labels: ['ENV · PROD'] }]);
    await waitFor(() =>
      expect(apiMock.githubIssuesEnriched.mock.calls.length).toBeGreaterThan(loads),
    );

    // The same issues are still selected for the next field.
    await waitFor(() => expect(screen.getByTestId('issues-bulk-assign')).toBeEnabled());
    fireEvent.click(screen.getByTestId('issues-bulk-assign'));
    fireEvent.click(await screen.findByTestId('issues-bulk-assign-option-octo'));
    expect(sent()).toEqual(['project-1', [1, 2], { kind: 'add-assignees', assignees: ['octo'] }]);

    await waitFor(() => expect(screen.getByTestId('issues-bulk-mark-as')).toBeEnabled());
    fireEvent.click(screen.getByTestId('issues-bulk-mark-as'));
    fireEvent.click(await screen.findByTestId('issues-bulk-not-planned'));
    expect(sent()).toEqual(['project-1', [1, 2], { kind: 'close', reason: 'not_planned' }]);
    await act(async () => {});
  });

  const openRowMenu = async (n: number) => {
    fireEvent.click(await screen.findByTestId(`issue-menu-${n}`));
  };

  test('the row menu deletes that issue after a confirmation, and the list reloads', async () => {
    apiMock.githubDeleteIssues.mockReturnValue(okAsync({ deleted: [2], failed: [] }));
    showIssues([issue(1), issue(2)]);
    await openRowMenu(2);
    const loads = apiMock.githubIssuesEnriched.mock.calls.length;
    fireEvent.click(await screen.findByTestId('issue-delete-2'));
    expect(apiMock.githubDeleteIssues).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId('confirm-dialog-confirm'));

    expect(apiMock.githubDeleteIssues).toHaveBeenCalledWith('project-1', [2]);
    await waitFor(() =>
      expect(apiMock.githubIssuesEnriched.mock.calls.length).toBeGreaterThan(loads),
    );
    expect(screen.queryByTestId('confirm-dialog-confirm')).toBeNull();
  });

  test('the row menu starts a thread in the grid with the prompt of the issue', async () => {
    const newThread = vi.fn(() => 1);
    useGridThreadOpener.setState({ newThread });
    try {
      // An issue with a branch offers it too.
      const linked = { ...issue(1), linkedBranch: 'repo/issue-1' };
      showIssues([linked]);
      await openRowMenu(1);
      fireEvent.click(await screen.findByTestId('issue-create-thread-1'));
      expect(newThread).toHaveBeenCalledWith(
        'project-1',
        'Fix GitHub issue #1: Issue 1\nURL: https://github.com/acme/repo/issues/1',
      );
      expect(useUIStore.getState().newThreadIssueContext).toBeNull();
    } finally {
      useGridThreadOpener.setState({ newThread: null });
    }
  });

  test('without the grid, the row menu opens the composer of the project', async () => {
    showIssues([issue(1)]);
    await openRowMenu(1);
    fireEvent.click(await screen.findByTestId('issue-create-thread-1'));
    expect(useUIStore.getState().newThreadProjectId).toBe('project-1');
    expect(useUIStore.getState().newThreadIssueContext?.title).toBe('Issue 1');
    useUIStore.getState().cancelNewThread();
  });

  test('without steer, a row has no menu', async () => {
    factory.canSteer = false;
    showIssues([issue(1)]);
    await screen.findByTestId('issue-item-1');
    expect(screen.queryByTestId('issue-menu-1')).toBeNull();
  });

  test('an issue GitHub refuses to delete stays selected', async () => {
    apiMock.githubDeleteIssues.mockReturnValue(
      okAsync({ deleted: [1], failed: [{ issueNumber: 2, message: 'Must be an admin' }] }),
    );
    showIssues([issue(1), issue(2)]);
    await startSelection('issue-select-1');
    fireEvent.click(screen.getByTestId('issue-select-2'));

    fireEvent.click(screen.getByTestId('issues-selection-delete'));
    await confirmDelete();

    await waitFor(() =>
      expect(screen.getByTestId('issues-selection-count')).toHaveTextContent(/^1\//),
    );
    expect(screen.getByTestId('issue-select-2')).toBeChecked();
  });
});
