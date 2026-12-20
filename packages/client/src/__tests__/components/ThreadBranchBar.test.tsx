import { describe, expect, mock, test } from 'bun:test';

import { screen } from '@testing-library/react';

import { ThreadBranchBar } from '@/components/review-pane/ThreadBranchBar';

import { mockT } from '../helpers/mock-i18n';
import { renderWithProviders } from '../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: mockT,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

describe('ThreadBranchBar', () => {
  test('shows the branch and its PR', () => {
    renderWithProviders(
      <ThreadBranchBar
        branch="feature/pr-branch"
        projectId="project-1"
        pr={{ prNumber: 51, prUrl: 'https://github.com/acme/repo/pull/51', prState: 'OPEN' }}
      />,
    );

    expect(screen.getByTestId('thread-branch-bar-branch')).toHaveTextContent('feature/pr-branch');
    expect(screen.getByTestId('thread-branch-bar-pr')).toHaveTextContent('#51');
    expect(screen.getByTestId('thread-branch-bar-pr-external')).toHaveAttribute(
      'href',
      'https://github.com/acme/repo/pull/51',
    );
    // Only the branch and the PR: no PR title, merge line or CI checks.
    expect(screen.queryByText('wants to merge')).not.toBeInTheDocument();
  });

  test('shows only the branch when it has no PR', () => {
    renderWithProviders(<ThreadBranchBar branch="main" projectId="project-1" pr={null} />);

    expect(screen.getByTestId('thread-branch-bar-branch')).toHaveTextContent('main');
    expect(screen.queryByTestId('thread-branch-bar-pr')).not.toBeInTheDocument();
  });

  test('labels the branch as the current one', () => {
    renderWithProviders(<ThreadBranchBar branch="main" projectId="project-1" pr={null} />);

    expect(screen.getByTestId('thread-branch-bar-label')).toHaveTextContent('Current branch');
  });

  test('is a line of its own above the search row (unified-tool-workbench)', () => {
    renderWithProviders(<ThreadBranchBar branch="main" projectId="project-1" pr={null} />);

    expect(screen.getByTestId('thread-branch-bar')).toHaveClass('border-b');
  });

  test('renders nothing without a branch or a PR', () => {
    renderWithProviders(<ThreadBranchBar branch={undefined} projectId="" pr={null} />);

    expect(screen.queryByTestId('thread-branch-bar')).not.toBeInTheDocument();
  });
});
