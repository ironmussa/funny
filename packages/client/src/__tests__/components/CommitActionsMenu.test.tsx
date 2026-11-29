import { describe, expect, test, vi, mock } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';

import { CommitActionsMenu } from '@/components/commit-graph/CommitActionsMenu';

import { renderWithProviders } from '../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallbackOrOpts?: string | Record<string, any>) =>
      typeof fallbackOrOpts === 'string' ? fallbackOrOpts : fallbackOrOpts?.defaultValue || _key,
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

describe('CommitActionsMenu', () => {
  const rebaseEvent = {
    id: 'rebase-1',
    kind: 'rebase' as const,
    label: 'rebase',
    branch: 'feature/auth',
    onto: 'main',
    startedAt: '2026-06-20T19:51:20-06:00',
    finishedAt: '2026-06-20T20:17:55-06:00',
    startHash: 'aaa111',
    startShortHash: 'aaa111',
    finishHash: '1111111111111111111111111111111111111111',
    finishShortHash: '1111111',
    completed: true,
    steps: [],
    commitHashes: ['1111111111111111111111111111111111111111'],
    commitPairs: [],
  };

  test('shows GitHub action when a remote commit URL is available', () => {
    renderWithProviders(
      <CommitActionsMenu
        hash="1111111111111111111111111111111111111111"
        shortHash="1111111"
        githubUrl="https://github.com/acme/funny/commit/1111111111111111111111111111111111111111"
        projectModeId={null}
        onAfterAction={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('graph-commit-more-1111111'));

    expect(screen.getByTestId('graph-commit-menu-github-1111111')).toBeInTheDocument();
  });

  test('offers "Discard stash" only on the stash tip', () => {
    const { unmount } = renderWithProviders(
      <CommitActionsMenu
        hash="1111111111111111111111111111111111111111"
        shortHash="1111111"
        githubUrl={null}
        projectModeId="project-1"
        isStashTip
        onAfterAction={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('graph-commit-more-1111111'));
    expect(screen.getByTestId('graph-commit-menu-drop-stash-1111111')).toBeInTheDocument();
    unmount();

    renderWithProviders(
      <CommitActionsMenu
        hash="1111111111111111111111111111111111111111"
        shortHash="1111111"
        githubUrl={null}
        projectModeId="project-1"
        onAfterAction={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('graph-commit-more-1111111'));
    expect(screen.queryByTestId('graph-commit-menu-drop-stash-1111111')).not.toBeInTheDocument();
  });

  test('hides GitHub action when the commit is local-only', () => {
    renderWithProviders(
      <CommitActionsMenu
        hash="1111111111111111111111111111111111111111"
        shortHash="1111111"
        githubUrl={null}
        projectModeId={null}
        onAfterAction={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('graph-commit-more-1111111'));

    expect(screen.queryByTestId('graph-commit-menu-github-1111111')).not.toBeInTheDocument();
  });

  test('shows rebase details action when the row has rebase metadata', () => {
    const onSelectRebaseEvent = vi.fn();
    renderWithProviders(
      <CommitActionsMenu
        hash="1111111111111111111111111111111111111111"
        shortHash="1111111"
        githubUrl={null}
        projectModeId={null}
        rebaseEvents={[rebaseEvent]}
        onSelectRebaseEvent={onSelectRebaseEvent}
        onAfterAction={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('graph-commit-more-1111111'));

    const item = screen.getByTestId('graph-commit-menu-rebase-details-1111111');
    expect(item).toHaveTextContent('View rebase details: feature/auth -> main');

    fireEvent.click(item);

    expect(onSelectRebaseEvent).toHaveBeenCalledWith(rebaseEvent);
  });

  test('shows merge and rebase actions for target branches', () => {
    renderWithProviders(
      <CommitActionsMenu
        hash="1111111111111111111111111111111111111111"
        shortHash="1111111"
        githubUrl={null}
        projectModeId="p1"
        targetBranches={['master']}
        onAfterAction={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('graph-commit-more-1111111'));

    expect(screen.getByTestId('graph-commit-menu-merge-current-into-master')).toHaveTextContent(
      'Merge current branch into master',
    );
    expect(screen.getByTestId('graph-commit-menu-rebase-current-onto-master')).toHaveTextContent(
      'Rebase current branch onto master',
    );
  });

  test('starts a new thread from a branch at the commit', () => {
    const onCreateThreadFromBranch = vi.fn();
    renderWithProviders(
      <CommitActionsMenu
        hash="1111111111111111111111111111111111111111"
        shortHash="1111111"
        githubUrl={null}
        projectModeId="p1"
        threadBranches={['feat/x']}
        onCreateThreadFromBranch={onCreateThreadFromBranch}
        onAfterAction={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('graph-commit-more-1111111'));

    const item = screen.getByTestId('graph-commit-menu-new-thread-feat/x');
    expect(item).toHaveTextContent('New thread from feat/x');
    fireEvent.click(item);
    expect(onCreateThreadFromBranch).toHaveBeenCalledWith('feat/x');
  });

  test('hides new-thread items without a handler', () => {
    renderWithProviders(
      <CommitActionsMenu
        hash="1111111111111111111111111111111111111111"
        shortHash="1111111"
        githubUrl={null}
        projectModeId="p1"
        threadBranches={['feat/x']}
        onAfterAction={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('graph-commit-more-1111111'));

    expect(screen.queryByTestId('graph-commit-menu-new-thread-feat/x')).not.toBeInTheDocument();
  });

  test('offers pull and push through the branch card handlers', () => {
    const onPullBranch = vi.fn();
    const onPushBranch = vi.fn();
    renderWithProviders(
      <CommitActionsMenu
        hash="1111111111111111111111111111111111111111"
        shortHash="1111111"
        githubUrl={null}
        projectModeId="project-1"
        localBranches={['feat/x']}
        pullBranches={['main']}
        onPushBranch={onPushBranch}
        onPullBranch={onPullBranch}
        onAfterAction={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('graph-commit-more-1111111'));
    fireEvent.click(screen.getByTestId('graph-commit-menu-pull-main'));
    expect(onPullBranch).toHaveBeenCalledWith('main');

    fireEvent.click(screen.getByTestId('graph-commit-more-1111111'));
    fireEvent.click(screen.getByTestId('graph-commit-menu-push-feat/x'));
    expect(onPushBranch).toHaveBeenCalledWith('feat/x');
  });

  test('has no pull item without a pull handler', () => {
    renderWithProviders(
      <CommitActionsMenu
        hash="1111111111111111111111111111111111111111"
        shortHash="1111111"
        githubUrl={null}
        projectModeId="project-1"
        pullBranches={['main']}
        onAfterAction={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('graph-commit-more-1111111'));
    expect(screen.queryByTestId('graph-commit-menu-pull-main')).not.toBeInTheDocument();
  });
});
