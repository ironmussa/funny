import { describe, expect, test } from 'bun:test';

import type { EnrichedGitHubIssue } from '@funny/shared';
import { screen } from '@testing-library/react';

import { SubIssuesBadge } from '@/components/SubIssuesBadge';

import { renderWithProviders } from '../helpers/render';

function issue(summary?: EnrichedGitHubIssue['sub_issues_summary']): EnrichedGitHubIssue {
  return {
    number: 780,
    title: 'Automation: Complex files',
    state: 'open',
    body: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    html_url: 'https://github.com/acme/repo/issues/780',
    user: null,
    labels: [],
    comments: 0,
    sub_issues_summary: summary,
    linkedBranch: null,
    linkedPR: null,
    suggestedBranchName: 'issue-780',
  };
}

describe('SubIssuesBadge', () => {
  test.each([
    [0, 3],
    [1, 2],
    [3, 3],
  ])('shows %i of %i closed', (completed, total) => {
    renderWithProviders(<SubIssuesBadge issue={issue({ completed, total })} />);
    expect(screen.getByTestId('issue-sub-issues-780')).toHaveTextContent(`${completed}/${total}`);
  });

  test('shows nothing for an issue without sub-issues', () => {
    renderWithProviders(
      <>
        <SubIssuesBadge issue={issue({ completed: 0, total: 0 })} />
        <SubIssuesBadge issue={issue()} />
      </>,
    );
    expect(screen.queryByTestId('issue-sub-issues-780')).toBeNull();
  });
});
