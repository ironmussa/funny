import { describe, expect, mock, test, vi } from 'bun:test';

import type { GitStatusInfo, Thread } from '@funny/shared';
import { fireEvent, screen } from '@testing-library/react';

import { ThreadItem, type ThreadItemProps } from '@/components/sidebar/ThreadItem';
import { buildThread } from '@/data/threads/testing';

import { mockT } from '../../helpers/mock-i18n';
import { renderWithProviders } from '../../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const status = (overrides: Partial<GitStatusInfo> = {}): GitStatusInfo => ({
  threadId: 't1',
  branchKey: 'p1:main',
  state: 'dirty',
  dirtyFileCount: 64,
  unpushedCommitCount: 3,
  unpulledCommitCount: 0,
  hasRemoteBranch: true,
  isMergedIntoBase: false,
  linesAdded: 10,
  linesDeleted: 2,
  ...overrides,
});

function renderRow(thread: Partial<Thread>, props: Partial<ThreadItemProps> = {}) {
  return renderWithProviders(
    <ThreadItem
      thread={buildThread({
        id: 't1',
        projectId: 'p1',
        title: 'A thread',
        status: 'completed',
        stage: 'in_progress',
        lastAssistantMessage: 'done',
        ...thread,
      })}
      projectPath="/repo"
      subtitle="funny"
      isSelected={false}
      onSelect={vi.fn()}
      compact="without-project"
      {...props}
    />,
  );
}

const row = () => screen.getByTestId('thread-item-t1');

describe('compact ThreadItem', () => {
  test('a local thread has a second line too: its branch and the diff line', () => {
    renderRow({ mode: 'local', branch: 'main' }, { gitStatus: status() });
    expect(screen.getByTestId('thread-powerline-t1')).toHaveTextContent(/^main$/);
    expect(screen.getByTestId('thread-git-dirty-t1')).toHaveTextContent('64·+10-2');
    // The project checkout's unpushed commits are not repeated on each of its threads.
    expect(screen.queryByTestId('thread-git-sync-t1')).not.toBeInTheDocument();
  });

  test('a clean local thread still has two lines', () => {
    renderRow({ mode: 'local', branch: 'main' });
    expect(row().childElementCount).toBe(2);
  });

  test('a local thread keeps its pull request', () => {
    renderRow({ mode: 'local', branch: 'feat' }, { gitStatus: status({ prNumber: 52 }) });
    expect(screen.getByTestId('thread-pr-badge-t1')).toHaveTextContent('52');
    expect(screen.queryByTestId('thread-git-sync-t1')).not.toBeInTheDocument();
  });

  test('a worktree thread shows its own branch and changes', () => {
    renderRow(
      { mode: 'worktree', branch: 'feat/x', baseBranch: 'main', worktreePath: '/wt/feat-x' },
      { gitStatus: status() },
    );
    const powerline = screen.getByTestId('thread-powerline-t1');
    expect(powerline).toHaveTextContent('feat/x');
    expect(powerline).not.toHaveTextContent('funny');
    expect(screen.getByTestId('thread-git-dirty-t1')).toHaveTextContent('64·+10-2');
  });

  test('a sandbox thread’s branch carries the cloud icon when no project is named', () => {
    renderRow({ mode: 'local', runtime: 'sandbox', branch: 'feat/y' });
    const powerline = screen.getByTestId('thread-powerline-t1');
    expect(powerline).toHaveTextContent('feat/y');
    expect(powerline.querySelector('.lucide-cloud')).not.toBeNull();
  });

  test('the project chip has a neutral background', () => {
    renderRow(
      { mode: 'local', branch: 'main' },
      { compact: 'with-project', projectColor: '#ff0000' },
    );
    const chip = screen.getByTestId('powerline-segment-project');
    expect(chip).toHaveTextContent('funny');
    expect(chip.style.backgroundColor).toBe('');
    expect(chip.style.getPropertyValue('--segment-icon-color')).toBe('#ff0000');
  });

  test('the title’s tooltip has the project, the branch and the changes', async () => {
    renderRow({ mode: 'local', branch: 'main' }, { gitStatus: status() });
    fireEvent.mouseEnter(screen.getByTestId('thread-row-title-t1'));
    fireEvent.mouseMove(screen.getByTestId('thread-row-title-t1'));
    const details = await screen.findByTestId('thread-row-details-t1');
    expect(details).toHaveTextContent('funny');
    expect(details).toHaveTextContent('powerline.tooltipLocalBranch');
    expect(details).toHaveTextContent('gitStats.dirtyFilesInProjectFolder');
    expect(details).toHaveTextContent('+10');
  });

  test('a row that is not compact shows its changes, with the same powerline', () => {
    renderRow({ mode: 'local', branch: 'main' }, { compact: undefined, gitStatus: status() });
    expect(screen.getByTestId('thread-powerline-t1')).toHaveTextContent('funny');
    expect(screen.getByTestId('thread-powerline-t1')).not.toHaveTextContent('main');
    expect(screen.getByTestId('thread-git-dirty-t1')).toHaveTextContent('64');
  });
});
