import { afterEach, beforeEach, describe, expect, test, setSystemTime, vi, mock } from 'bun:test';

import type { PRDetail } from '@funny/shared';
import { fireEvent, screen } from '@testing-library/react';

import { PRSummaryCard } from '@/components/PRSummaryCard';
import { createDataLayer } from '@/data/data-layer';
import { seedPR } from '@/data/pull-requests/queries';
import { replaceDataLayer } from '@/data/runtime';

import { mockT } from '../helpers/mock-i18n';
import { renderWithProviders } from '../helpers/render';

mock.module('@/lib/api/github', () => ({
  githubApi: {
    githubPRDetail: vi.fn(),
    githubPRThreads: vi.fn(),
  },
}));

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: mockT,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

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
    additions: 12,
    deletions: 4,
    changed_files: 3,
    commits: 2,
    head: { ref: 'feature/pr-branch', sha: 'abc123' },
    base: { ref: 'qa' },
    user: {
      login: 'argenisleon',
      avatar_url: 'https://example.test/argenis.png',
    },
    review_decision: 'APPROVED',
    checks: [],
    checks_passed: 0,
    checks_failed: 0,
    checks_pending: 0,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:01:00.000Z',
    last_commit: {
      sha: 'abc123',
      message: 'fix: handle edge case',
      author: { login: 'alice', avatar_url: 'https://example.test/alice.png' },
      author_name: 'Raw Author',
      date: '2026-01-01T00:01:00.000Z',
    },
    ...overrides,
  };
}

describe('PRSummaryCard', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setSystemTime(new Date('2026-01-01T00:31:00.000Z'));
    // Fresh detail and threads, so the card's mount fetch is skipped.
    replaceDataLayer(createDataLayer({ userId: null }));
    seedPR('project-1', 51, { detail: makeDetail(), threads: [] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('renders number, title, merge line, updated time, and last commit author', () => {
    renderWithProviders(
      <PRSummaryCard
        projectId="project-1"
        prNumber={51}
        prUrl="https://github.com/acme/repo/pull/51"
        prState="OPEN"
        visible
      />,
    );

    const number = screen.getByTestId('pr-summary-number');
    expect(screen.getByTestId('pr-summary-number-external')).toHaveAttribute(
      'href',
      'https://github.com/acme/repo/pull/51',
    );
    expect(number).toHaveTextContent('#51');
    expect(screen.getByTestId('pr-summary-title')).toHaveTextContent(
      'fix(core): throttle public auth token endpoints',
    );

    const mergeLine = screen.getByTestId('pr-summary-merge-info');
    // The author is a chip (avatar and name), then the sentence.
    expect(mergeLine).toHaveTextContent('argenisleon');
    expect(mergeLine).toHaveTextContent('wants to merge 2 commits into');
    expect(mergeLine).toHaveTextContent('qa');
    expect(mergeLine).toHaveTextContent('from');
    expect(mergeLine).toHaveTextContent('feature/pr-branch');

    const meta = screen.getByTestId('pr-summary-meta');
    expect(meta).toHaveTextContent('Updated 30m ago');
    expect(meta).toHaveTextContent('Last commit by');
    expect(meta).toHaveTextContent('alice');

    const status = screen.getByTestId('pr-summary-status');
    expect(status).not.toHaveTextContent('Open');
    expect(status).toHaveTextContent('+12');
    expect(status).toHaveTextContent('-4');
    expect(status).toHaveTextContent('3');
    expect(status).toHaveTextContent('Approved');
    expect(screen.getAllByText('Ready to merge')).toHaveLength(1);
  });

  test('links CI check titles without rendering a duplicate link icon action', () => {
    seedPR('project-1', 51, {
      detail: makeDetail({
        checks: [
          {
            id: 101,
            name: 'jest core --coverage (gate)',
            status: 'completed',
            conclusion: 'failure',
            html_url: 'https://github.com/acme/repo/actions/runs/101',
            started_at: null,
            completed_at: null,
            app_name: 'GitHub Actions',
          },
        ],
        checks_passed: 0,
        checks_failed: 1,
        checks_pending: 0,
      }),
    });

    renderWithProviders(
      <PRSummaryCard
        projectId="project-1"
        prNumber={51}
        prUrl="https://github.com/acme/repo/pull/51"
        prState="OPEN"
        visible
      />,
    );

    fireEvent.click(screen.getByTestId('pr-summary-checks-toggle'));

    const checkLink = screen.getByTestId('pr-check-link-101');
    expect(checkLink).toHaveTextContent('jest core --coverage (gate)');
    expect(checkLink).toHaveAttribute('href', 'https://github.com/acme/repo/actions/runs/101');
    expect(checkLink.querySelector('svg')).not.toBeInTheDocument();
  });

  test('does not render a redundant merged status badge', () => {
    seedPR('project-1', 51, {
      detail: makeDetail({ state: 'closed', merged: true, mergeable_state: 'unknown' }),
    });

    renderWithProviders(
      <PRSummaryCard
        projectId="project-1"
        prNumber={51}
        prUrl="https://github.com/acme/repo/pull/51"
        prState="MERGED"
        visible
      />,
    );

    expect(screen.getByTestId('pr-summary-number')).toHaveTextContent('#51');
    expect(screen.queryByText('Merged')).not.toBeInTheDocument();
  });
});
