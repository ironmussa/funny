import { describe, expect, test, vi, mock } from 'bun:test';

import { act, fireEvent, screen } from '@testing-library/react';

import { BranchActionsMenu } from '@/components/commit-graph/BranchActionsMenu';

import { renderWithProviders } from '../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallbackOrOpts?: string | Record<string, any>) =>
      typeof fallbackOrOpts === 'string' ? fallbackOrOpts : fallbackOrOpts?.defaultValue || _key,
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

/** Open the branch ⋮ menu and let its popup position settle inside act. */
async function openMenu(branch: string) {
  await act(async () => {
    fireEvent.click(screen.getByTestId(`graph-branch-more-${branch}`));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('BranchActionsMenu', () => {
  test('copies the branch name and worktree path', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderWithProviders(
      <BranchActionsMenu
        branch="feat/x"
        worktreePath="/wt/feat-x"
        projectModeId="project-1"
        onAfterAction={vi.fn()}
      />,
    );

    await openMenu('feat/x');
    fireEvent.click(screen.getByTestId('graph-branch-menu-copy-branch-feat/x'));
    expect(writeText).toHaveBeenLastCalledWith('feat/x');

    await openMenu('feat/x');
    fireEvent.click(screen.getByTestId('graph-branch-menu-copy-worktree-path-feat/x'));
    expect(writeText).toHaveBeenLastCalledWith('/wt/feat-x');
  });

  test('focuses on the branch when handler is provided', async () => {
    const onFocusBranch = vi.fn();
    renderWithProviders(
      <BranchActionsMenu
        branch="feat/x"
        projectModeId={null}
        onFocusBranch={onFocusBranch}
        onAfterAction={vi.fn()}
      />,
    );

    await openMenu('feat/x');
    const item = screen.getByTestId('graph-branch-menu-focus-feat/x');
    expect(item).toHaveTextContent('Focus on feat/x');
    fireEvent.click(item);
    expect(onFocusBranch).toHaveBeenCalledWith('feat/x');
  });

  test('starts a new thread from the branch and hides it without a handler', async () => {
    const onCreateThreadFromBranch = vi.fn();
    const { unmount } = renderWithProviders(
      <BranchActionsMenu
        branch="feat/x"
        projectModeId="p1"
        onCreateThreadFromBranch={onCreateThreadFromBranch}
        onAfterAction={vi.fn()}
      />,
    );

    await openMenu('feat/x');
    const item = screen.getByTestId('graph-branch-menu-new-thread-feat/x');
    expect(item).toHaveTextContent('New thread from feat/x');
    fireEvent.click(item);
    expect(onCreateThreadFromBranch).toHaveBeenCalledWith('feat/x');
    unmount();

    renderWithProviders(
      <BranchActionsMenu branch="feat/x" projectModeId="p1" onAfterAction={vi.fn()} />,
    );
    await openMenu('feat/x');
    expect(screen.queryByTestId('graph-branch-menu-new-thread-feat/x')).not.toBeInTheDocument();
  });

  test('shows merge and rebase actions for target branches', async () => {
    renderWithProviders(
      <BranchActionsMenu
        branch="master"
        projectModeId="p1"
        isMergeRebaseTarget
        onAfterAction={vi.fn()}
      />,
    );

    await openMenu('master');

    expect(screen.getByTestId('graph-branch-menu-merge-current-into-master')).toHaveTextContent(
      'Merge current branch into master',
    );
    expect(screen.getByTestId('graph-branch-menu-rebase-current-onto-master')).toHaveTextContent(
      'Rebase current branch onto master',
    );
  });

  test('offers pull and push through the branch handlers, and hides pull without a handler', async () => {
    const onPullBranch = vi.fn();
    const onPushBranch = vi.fn();
    const { unmount } = renderWithProviders(
      <BranchActionsMenu
        branch="main"
        projectModeId="project-1"
        canPull
        canPush
        onPushBranch={onPushBranch}
        onPullBranch={onPullBranch}
        onAfterAction={vi.fn()}
      />,
    );

    await openMenu('main');
    fireEvent.click(screen.getByTestId('graph-branch-menu-pull-main'));
    expect(onPullBranch).toHaveBeenCalledWith('main');

    await openMenu('main');
    fireEvent.click(screen.getByTestId('graph-branch-menu-push-main'));
    expect(onPushBranch).toHaveBeenCalledWith('main');
    unmount();

    renderWithProviders(
      <BranchActionsMenu branch="main" projectModeId="project-1" canPull onAfterAction={vi.fn()} />,
    );
    await openMenu('main');
    expect(screen.queryByTestId('graph-branch-menu-pull-main')).not.toBeInTheDocument();
  });

  test('offers worktree removal and branch deletion, and confirms before acting', async () => {
    renderWithProviders(
      <BranchActionsMenu
        branch="feat"
        projectModeId="project-1"
        cleanupProjectId="project-1"
        removeWorktreeTarget={{ branch: 'feat', worktreePath: '/wt/feat' }}
        archiveThreadTarget={{
          branch: 'feat',
          worktreePath: '/wt/feat',
          thread: { id: 't1', title: 'Fix', active: false },
        }}
        canDeleteLocal
        canDeleteRemote
        onAfterAction={vi.fn()}
      />,
    );

    await openMenu('feat');
    expect(screen.getByTestId('graph-branch-menu-remove-worktree-feat')).toBeInTheDocument();
    expect(screen.getByTestId('graph-branch-menu-archive-thread-feat')).toBeInTheDocument();
    expect(screen.getByTestId('graph-branch-menu-delete-branch-feat')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId('graph-branch-menu-delete-remote-branch-feat'));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByTestId('confirm-dialog-confirm')).toBeInTheDocument();
  });

  test('has no clean-up items without targets', async () => {
    renderWithProviders(
      <BranchActionsMenu branch="feat" projectModeId="project-1" onAfterAction={vi.fn()} />,
    );
    await openMenu('feat');
    expect(screen.queryByTestId('graph-branch-menu-delete-branch-feat')).not.toBeInTheDocument();
  });
});
