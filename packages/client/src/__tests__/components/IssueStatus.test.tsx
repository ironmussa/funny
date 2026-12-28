import { describe, expect, test } from 'bun:test';

import type { EnrichedGitHubIssue } from '@funny/shared';
import { screen } from '@testing-library/react';

import { IssueBlockedBadge } from '@/components/IssueBlockedBadge';
import { IssueStateIcon } from '@/components/IssueStateIcon';

import { renderWithProviders } from '../helpers/render';

function issue(overrides: Partial<EnrichedGitHubIssue>): EnrichedGitHubIssue {
  return {
    number: 799,
    title: 'Stop admitting runs',
    state: 'open',
    body: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    html_url: 'https://github.com/acme/repo/issues/799',
    user: null,
    labels: [],
    comments: 0,
    linkedBranch: null,
    linkedPR: null,
    suggestedBranchName: 'issue-799',
    ...overrides,
  };
}

describe('IssueStateIcon', () => {
  test.each([
    ['open', undefined, 'open'],
    ['open', 'backlog', 'open'],
    ['open', 'started', 'started'],
    ['open', 'a_new_category', 'open'],
    ['closed', undefined, 'closed'],
    ['closed', 'completed', 'closed'],
    ['closed', 'not_planned', 'not-planned'],
    ['closed', 'duplicate', 'not-planned'],
  ] as const)('%s issue with status %s', (state, category, icon) => {
    const status = category ? { name: category, category } : null;
    renderWithProviders(<IssueStateIcon issue={{ state, status }} />);
    expect(screen.getByTestId(`issue-state-${icon}`)).toBeInTheDocument();
  });
});

describe('IssueBlockedBadge', () => {
  test('says an open issue is blocked', () => {
    renderWithProviders(
      <IssueBlockedBadge issue={issue({ issue_dependencies_summary: { blocked_by: 2 } })} />,
    );
    expect(screen.getByTestId('issue-blocked-799')).toHaveTextContent('Blocked');
  });

  test('shows nothing without open blockers, or for a closed issue', () => {
    renderWithProviders(
      <>
        <IssueBlockedBadge issue={issue({})} />
        <IssueBlockedBadge issue={issue({ issue_dependencies_summary: { blocked_by: 0 } })} />
        <IssueBlockedBadge
          issue={issue({ state: 'closed', issue_dependencies_summary: { blocked_by: 1 } })}
        />
      </>,
    );
    expect(screen.queryByTestId('issue-blocked-799')).toBeNull();
  });
});
