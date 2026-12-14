import { beforeAll, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import type { GitHubPR } from '@funny/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import { PinnedPRCard } from '@/components/PinnedPRCard';

import { mockT } from '../helpers/mock-i18n';
import { MARKDOWN_PRELOAD_TIMEOUT_MS, preloadMarkdownPipeline } from '../helpers/preload-markdown';
import { flushAsyncUpdates, renderWithProviders } from '../helpers/render';

const apiMock = (() => ({
  githubPRThreads: vi.fn(),
  githubPRConversation: vi.fn(),
  githubPRTimeline: vi.fn(),
}))();

mock.module('@/lib/api', () => ({
  api: apiMock,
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

describe('PinnedPRCard', () => {
  beforeAll(preloadMarkdownPipeline, MARKDOWN_PRELOAD_TIMEOUT_MS);

  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.githubPRThreads.mockReturnValue(okAsync({ threads: [] }));
    apiMock.githubPRTimeline.mockReturnValue(okAsync({ events: [] }));
    apiMock.githubPRConversation.mockReturnValue(okAsync({ comments: [], reviews: [] }));
  });

  test('shows the pull request updated time in the header', async () => {
    renderWithProviders(
      <PinnedPRCard
        pr={makePR({
          last_commit: {
            sha: 'abc123',
            message: 'fix: handle edge case',
            author: { login: 'alice', avatar_url: 'https://example.test/alice.png' },
            author_name: 'Raw Author',
            date: '2026-01-01T00:01:00.000Z',
          },
        })}
        projectId="project-1"
      />,
    );

    expect(screen.getByText(/Updated/)).toBeInTheDocument();
    expect(screen.getByText('Last commit by')).toBeInTheDocument();
    expect(screen.getByText('alice')).toBeInTheDocument();

    await waitFor(() => {
      expect(apiMock.githubPRThreads).toHaveBeenCalledWith('project-1', 51);
    });
  });

  test('falls back to the raw git author when the commit is not linked to GitHub', async () => {
    renderWithProviders(
      <PinnedPRCard
        pr={makePR({
          last_commit: {
            sha: 'def456',
            message: 'docs: update readme',
            author: null,
            author_name: 'Unlinked Author',
            date: '2026-01-01T00:01:00.000Z',
          },
        })}
        projectId="project-1"
      />,
    );
    await flushAsyncUpdates();

    expect(screen.getByText('Last commit by')).toBeInTheDocument();
    expect(screen.getByText('Unlinked Author')).toBeInTheDocument();
  });

  test('hideSummary hides the title line but keeps the PR description', async () => {
    renderWithProviders(
      <PinnedPRCard
        pr={makePR({ body: 'Adds a filter to the settings pages.' })}
        projectId="project-1"
        hideSummary
      />,
    );
    await flushAsyncUpdates();

    expect(screen.queryByTestId('pinned-pr-summary-51')).toBeNull();
    expect(await screen.findByText('Adds a filter to the settings pages.')).toBeVisible();
  });

  test('shows the merge summary and diff link in the header', async () => {
    renderWithProviders(<PinnedPRCard pr={makePR()} projectId="project-1" />);
    await flushAsyncUpdates();

    const mergeLine = screen.getByTestId('pinned-pr-merge-line-51');
    expect(mergeLine).toHaveTextContent('wants to merge 2 commits into');
    const author = within(mergeLine).getByTestId('author-badge');
    expect(author).toHaveTextContent(/argenisleon$/);
    expect(author).toHaveAttribute('href', 'https://github.com/argenisleon');
    expect(mergeLine).toHaveTextContent('qa');
    expect(mergeLine).toHaveTextContent('from');
    expect(mergeLine).toHaveTextContent('feature/pr-branch');
    expect(screen.getByTestId('pr-diff-link-51')).toHaveAttribute(
      'href',
      'https://github.com/acme/repo/pull/51/files',
    );
  });

  test('renders sanitized GitHub-style raw HTML in PR conversation comments', async () => {
    apiMock.githubPRConversation.mockReturnValue(
      okAsync({
        comments: [
          {
            id: 2461,
            author: 'coderabbitai[bot]',
            author_avatar_url: 'https://example.test/coderabbit.png',
            author_association: 'NONE',
            body: [
              '<!-- This is an auto-generated comment: summarize by coderabbit.ai -->',
              '<details><summary>Run configuration</summary>',
              '',
              '**Review profile:** CHILL<br>`app/Http/Controllers/Foo.php`',
              '',
              '</details>',
              '<script>alert(1)</script>',
              '<!-- end of auto-generated comment -->',
            ].join('\n'),
            created_at: '2026-01-01T00:01:00.000Z',
            updated_at: '2026-01-01T00:01:00.000Z',
            html_url: 'https://github.com/acme/repo/pull/51#issuecomment-2461',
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

    const { container } = renderWithProviders(<PinnedPRCard pr={makePR()} projectId="project-1" />);

    expect(await screen.findByText('Run configuration')).toBeInTheDocument();
    expect(screen.getByText('Review profile:')).toBeInTheDocument();
    expect(container.querySelector('details')).toBeInTheDocument();
    expect(container.querySelector('br')).toBeInTheDocument();
    expect(container.querySelector('script')).not.toBeInTheDocument();
    expect(container).not.toHaveTextContent('<details>');
    expect(container).not.toHaveTextContent('<!-- This is an auto-generated comment');
  });

  test('does not render a redundant merged status badge', async () => {
    renderWithProviders(
      <PinnedPRCard
        pr={makePR({ state: 'closed', merged_at: '2026-01-01T00:02:00.000Z' })}
        projectId="project-1"
      />,
    );
    await flushAsyncUpdates();

    expect(screen.queryByTestId('pinned-pr-merged-badge-51')).not.toBeInTheDocument();
    expect(screen.queryByText('Merged')).not.toBeInTheDocument();
    expect(screen.getByTestId('pinned-pr-link-51')).toHaveTextContent('#51');
  });

  test("lists one person's mentions as one group, in time order with the comments", async () => {
    const ref = (n: number) => ({
      kind: 'issue' as const,
      number: n,
      title: `Issue ${n}`,
      url: `https://github.com/acme/repo/issues/${n}`,
      state: 'open' as const,
      repo: 'acme/repo',
    });
    const alice = { login: 'alice', avatar_url: '' };
    apiMock.githubPRTimeline.mockReturnValue(
      okAsync({
        events: [
          {
            id: 'm1',
            created_at: '2026-01-01T00:01:00.000Z',
            actor: alice,
            type: 'cross-referenced',
            source: ref(7),
            willClose: false,
          },
          {
            id: 'm2',
            created_at: '2026-01-01T00:02:00.000Z',
            actor: alice,
            type: 'cross-referenced',
            source: ref(8),
            willClose: false,
          },
          {
            id: 'l1',
            created_at: '2026-01-01T00:10:00.000Z',
            actor: alice,
            type: 'labeled',
            label: { name: 'bug', color: 'ff0000' },
          },
        ],
      }),
    );
    apiMock.githubPRConversation.mockReturnValue(
      okAsync({
        comments: [
          {
            id: 9,
            author: 'bob',
            author_avatar_url: '',
            author_association: 'MEMBER',
            body: 'Looks good',
            created_at: '2026-01-01T00:05:00.000Z',
            updated_at: '2026-01-01T00:05:00.000Z',
            html_url: '',
          },
        ],
        reviews: [],
      }),
    );

    renderWithProviders(<PinnedPRCard pr={makePR()} projectId="project-1" />);

    const timeline = await screen.findByTestId('pr-timeline');
    await waitFor(() => expect(within(timeline).getAllByRole('listitem')).toHaveLength(5));
    const mentions = within(timeline).getAllByTestId('pr-timeline-event-mentions');
    expect(mentions).toHaveLength(1);
    expect(within(mentions[0]).getByTestId('issue-detail-ref-issue-7')).toBeInTheDocument();
    expect(within(mentions[0]).getByTestId('issue-detail-ref-issue-8')).toBeInTheDocument();
    // description, mentions, comment, label, composer
    const order = within(timeline)
      .getAllByRole('listitem')
      .map(
        (li) =>
          li.getAttribute('data-testid') ??
          li.querySelector('[data-testid]')?.getAttribute('data-testid'),
      );
    expect(order).toEqual([
      'pr-timeline-description',
      'pr-timeline-event-mentions',
      'pinned-pr-comment-9',
      'pr-timeline-event-labels',
      'pr-comment-composer',
    ]);
  });
});
