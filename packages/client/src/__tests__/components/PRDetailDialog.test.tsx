import { beforeAll, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import type { GitHubPR, PRDetail } from '@funny/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import { PRDetailDialog } from '@/components/PRDetailDialog';
import { createDataLayer } from '@/data/data-layer';
import { replaceDataLayer } from '@/data/runtime';

import { mockT } from '../helpers/mock-i18n';
import { MARKDOWN_PRELOAD_TIMEOUT_MS, preloadMarkdownPipeline } from '../helpers/preload-markdown';
import { renderWithProviders } from '../helpers/render';

const apiMock = (() => ({
  githubPRFiles: vi.fn(),
  githubPRCommits: vi.fn(),
  githubPRFileContent: vi.fn(),
  githubPRThreads: vi.fn(),
  githubPRConversation: vi.fn(),
  githubPRTimeline: vi.fn(),
}))();
const githubApiMock = (() => ({
  githubPRDetail: vi.fn(),
}))();

mock.module('@/lib/api', () => ({
  api: apiMock,
}));
mock.module('@/lib/api/github', () => ({
  githubApi: githubApiMock,
}));

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: mockT,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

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

describe('PRDetailDialog', () => {
  beforeAll(preloadMarkdownPipeline, MARKDOWN_PRELOAD_TIMEOUT_MS);

  beforeEach(() => {
    vi.clearAllMocks();
    replaceDataLayer(createDataLayer({ userId: null }));
    apiMock.githubPRFiles.mockReturnValue(okAsync({ files: [] }));
    apiMock.githubPRCommits.mockReturnValue(okAsync({ commits: [] }));
    apiMock.githubPRThreads.mockReturnValue(okAsync({ threads: [] }));
    apiMock.githubPRTimeline.mockReturnValue(okAsync({ events: [] }));
    githubApiMock.githubPRDetail.mockReturnValue(okAsync(makeDetail()));
    apiMock.githubPRConversation.mockReturnValue(
      okAsync({
        comments: [
          {
            id: 101,
            author: 'alice',
            author_avatar_url: 'https://example.test/alice.png',
            author_association: 'MEMBER',
            body: 'Can we verify this path?',
            created_at: '2026-01-01T00:01:00.000Z',
            updated_at: '2026-01-01T00:01:00.000Z',
            html_url: 'https://github.com/acme/repo/pull/51#issuecomment-101',
            reactions: {
              total: 0,
              plus1: 0,
              minus1: 0,
              laugh: 0,
              hooray: 0,
              confused: 0,
              heart: 0,
              rocket: 0,
              eyes: 0,
            },
          },
        ],
        reviews: [],
      }),
    );
  });

  test('shows PR info and conversation as separate tabs', async () => {
    renderWithProviders(
      <PRDetailDialog
        open
        onOpenChange={vi.fn()}
        projectId="project-1"
        pr={makePR()}
        currentUserLogin="argenisleon"
      />,
    );

    expect(screen.getByTestId('pr-detail-badge')).toHaveTextContent('#51');
    expect(screen.getByTestId('pr-detail-title')).toHaveTextContent(
      'fix(core): throttle public auth token endpoints',
    );
    const mergeLine = screen.getByTestId('pr-detail-merge-line');
    expect(mergeLine).toHaveTextContent('wants to merge 2 commits into');
    // The author is the author chip, linking to their GitHub profile.
    expect(within(mergeLine).getByTestId('author-badge')).toHaveAttribute(
      'href',
      'https://github.com/argenisleon',
    );
    expect(screen.queryByText('Open')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId('pr-detail-status')).toHaveTextContent('+103');
    });
    expect(screen.getByTestId('pr-detail-status')).toHaveTextContent('-37');
    expect(screen.getByTestId('pr-detail-status')).toHaveTextContent('2');
    expect(screen.getByTestId('pr-detail-status')).toHaveTextContent('Ready to merge');
    expect(screen.getByTestId('pr-detail-tab-info')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('pr-detail-commit-select')).toBeInTheDocument();
    expect(screen.getByTestId('pr-detail-tab-conversation')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('pr-detail-tab-conversation'));

    await waitFor(() => {
      expect(apiMock.githubPRConversation).toHaveBeenCalledWith('project-1', 51);
    });
    expect(screen.getByTestId('pinned-pr-card-51')).toBeInTheDocument();
    expect(screen.queryByTestId('pinned-pr-link-51')).toBeNull();
    expect(await screen.findByText('Can we verify this path?')).toBeInTheDocument();
  });

  test('Escape closes it while a link of its header has the focus', async () => {
    const onOpenChange = vi.fn();
    renderWithProviders(
      <PRDetailDialog open onOpenChange={onOpenChange} projectId="project-1" pr={makePR()} />,
    );
    const badge = screen.getByTestId('pr-detail-badge');
    // The dialog opens with the focus on its first link: the number chip.
    await waitFor(() => expect(document.activeElement === badge).toBe(true));

    fireEvent.keyDown(badge, { key: 'Escape' });

    expect(onOpenChange).toHaveBeenCalledWith(false, expect.anything());
  });

  test('the file list is resized by dragging its edge, and keeps its width', async () => {
    localStorage.clear();
    const dialog = (
      <PRDetailDialog open onOpenChange={vi.fn()} projectId="project-1" pr={makePR()} />
    );
    const width = () =>
      screen.getByTestId('pr-detail-file-tree').style.getPropertyValue('--file-sidebar-width');
    const { unmount } = renderWithProviders(dialog);
    const handle = await screen.findByTestId('pr-detail-sidebar-resize');
    handle.setPointerCapture = vi.fn();
    handle.releasePointerCapture = vi.fn();
    expect(width()).toBe('280px');

    fireEvent.pointerDown(handle, { clientX: 280, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 400, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientX: 400, pointerId: 1 });
    expect(width()).toBe('400px');

    unmount();
    renderWithProviders(dialog);
    await screen.findByTestId('pr-detail-sidebar-resize');
    expect(width()).toBe('400px');
  });

  test('says the state of the CI, and opens the list of its checks', async () => {
    const check = (id: number, over: Partial<PRDetail['checks'][number]>) => ({
      id,
      name: `check-${id}`,
      status: 'completed' as const,
      conclusion: 'success' as const,
      html_url: null,
      started_at: null,
      completed_at: null,
      app_name: null,
      ...over,
    });
    githubApiMock.githubPRDetail.mockReturnValue(
      okAsync(
        makeDetail({
          checks: [
            check(1, {}),
            check(2, {}),
            check(3, { conclusion: 'skipped' }),
            check(4, {
              status: 'in_progress',
              conclusion: null,
              app_name: 'GitHub Actions',
              workflow_name: 'CI',
              event: 'pull_request',
            }),
          ],
        }),
      ),
    );
    renderWithProviders(
      <PRDetailDialog open onOpenChange={vi.fn()} projectId="project-1" pr={makePR()} />,
    );

    const bar = await screen.findByTestId('pr-detail-checks-bar');
    expect(bar).toHaveTextContent("Some checks haven't completed yet");
    const segments = within(bar).getAllByTestId(/^pr-detail-checks-bar-segment-/);
    expect(
      segments.map((s) => [
        s.dataset.testid?.split('-').at(-1),
        s.style.getPropertyValue('--checks'),
      ]),
    ).toEqual([
      ['successful', '2'],
      ['skipped', '1'],
      ['running', '1'],
    ]);
    expect(screen.getByTestId('pr-detail-tab-checks')).toHaveTextContent('4');

    fireEvent.click(bar);
    const list = await screen.findByTestId('pr-checks-list');
    // What is not done comes before what passed; the row says its state, not the app's name.
    expect(within(list).getAllByTestId(/^ci-check-\d+$/)[0]).toHaveTextContent(
      'CI / check-4 (pull_request)In progress',
    );
  });

  test('shows the diff stats and the status on the line of the branches', async () => {
    renderWithProviders(
      <PRDetailDialog open onOpenChange={vi.fn()} projectId="project-1" pr={makePR()} />,
    );
    const status = await screen.findByTestId('pr-detail-status');
    expect(screen.getByTestId('pr-detail-merge-line').nextElementSibling).toBe(status);
  });

  test('a review someone asked for shows instead of ready to merge', async () => {
    githubApiMock.githubPRDetail.mockReturnValue(
      okAsync(makeDetail({ mergeable_state: 'blocked', review_decision: 'REVIEW_REQUESTED' })),
    );
    renderWithProviders(
      <PRDetailDialog open onOpenChange={vi.fn()} projectId="project-1" pr={makePR()} />,
    );
    await waitFor(() =>
      expect(screen.getByTestId('pr-detail-status')).toHaveTextContent('Review requested'),
    );
    expect(screen.getByTestId('pr-detail-status')).not.toHaveTextContent('Ready to merge');
  });

  test('shows no CI bar for a pull request without checks', async () => {
    renderWithProviders(
      <PRDetailDialog open onOpenChange={vi.fn()} projectId="project-1" pr={makePR()} />,
    );
    await waitFor(() =>
      expect(screen.getByTestId('pr-detail-status')).toHaveTextContent('Ready to merge'),
    );
    expect(screen.queryByTestId('pr-detail-checks-bar')).toBeNull();
  });
});
