import { describe, expect, mock, test, vi } from 'bun:test';

import type { GitStatusInfo, PRDetail, Thread } from '@funny/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';

import { ThreadItem, type ThreadItemProps } from '@/components/sidebar/ThreadItem';
import { seedBackgroundActivity } from '@/data/background/testing';
import { seedPR } from '@/data/pull-requests/queries';
import { buildThread } from '@/data/threads/testing';
import { branchColor } from '@/lib/graph-colors';
import { useGitHubItemViewerStore } from '@/stores/github-item-viewer-store';

import { buildJob, buildWatcher } from '../../helpers/builders-lib';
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
      hoverCard
      {...props}
    />,
  );
}

const row = () => screen.getByTestId('thread-item-t1');

describe('compact ThreadItem', () => {
  test('a row is one line: its branch and uncommitted changes are only in the card', () => {
    renderRow({ mode: 'local', branch: 'main' }, { gitStatus: status() });
    expect(row().childElementCount).toBe(1);
    expect(row()).not.toHaveTextContent('main');
    expect(screen.queryByTestId('thread-git-dirty-t1')).not.toBeInTheDocument();
    // The project checkout's unpushed commits are not repeated on each of its threads.
    expect(screen.queryByTestId('thread-git-sync-t1')).not.toBeInTheDocument();
  });

  test('a thread’s pull request is an icon on the title’s line, without its number', () => {
    renderRow({ mode: 'local', branch: 'feat' }, { gitStatus: status({ prNumber: 52 }) });
    const chip = screen.getByTestId('thread-pr-badge-t1');
    expect(chip.querySelector('svg')).toBeInTheDocument();
    // The number is for screen readers only.
    expect(screen.getByText('PR #52')).toHaveClass('sr-only');
    expect(row().childElementCount).toBe(1);
  });

  test('on hover a pinned row gives up title width only for Done: its pin and ⋮ have their place', () => {
    const hoverRoom = () =>
      [...row().firstElementChild!.classList].filter((c) => /^group-hover.*:pr-/.test(c));
    const actions = { onPin: vi.fn(), onArchive: vi.fn() };
    const { unmount } = renderRow({ pinned: true }, actions);
    expect(hoverRoom()).toHaveLength(1);
    expect(hoverRoom()[0]).toContain('group-has-[[data-done-action]]');
    expect(screen.getByTestId('thread-item-done-t1')).toHaveAttribute('data-done-action');
    unmount();
    renderRow({ pinned: true, stage: 'done' }, actions);
    expect(document.querySelector('[data-done-action]')).toBeNull();
  });

  test('the row’s icons open nothing on a click: it goes to the row', () => {
    seedBackgroundActivity({ jobs: [buildJob({ id: 'j1', threadId: 't1', status: 'running' })] });
    const onSelect = vi.fn();
    renderRow({ mode: 'local', branch: 'feat' }, { onSelect, gitStatus: status({ prNumber: 52 }) });
    fireEvent.click(screen.getByTestId('thread-pr-badge-t1'));
    fireEvent.click(screen.getByTestId('thread-job-indicator-t1'));
    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(row().querySelector('button')).toBeNull();
    expect(screen.queryByTestId('thread-job-popover-t1')).toBeNull();
    act(() => seedBackgroundActivity({}));
  });

  test('the row’s card tells the pull request and what is running, all in one', async () => {
    const url = 'https://github.com/acme/app/pull/52';
    const detail = {
      number: 52,
      title: 'feat: narrowed snapshots',
      state: 'closed',
      merged: true,
      draft: false,
      html_url: url,
      additions: 706,
      deletions: 153,
      changed_files: 13,
    } as PRDetail;
    seedPR('p1', 52, { detail });
    seedBackgroundActivity({
      jobs: [
        buildJob({
          id: 'j1',
          threadId: 't1',
          status: 'running',
          command: 'bun dev',
          pid: 4242,
          startedAt: new Date(Date.now() - 8 * 60_000).toISOString(),
        }),
      ],
      watchers: [
        buildWatcher({ id: 'w1', threadId: 't1', key: 'ci', label: 'CI of the branch' }),
        buildWatcher({ id: 'w2', threadId: 't1', key: 'pr', label: 'Approval of the PR' }),
      ],
    });
    renderRow(
      { mode: 'local', branch: 'feat' },
      { gitStatus: status({ prNumber: 52, prState: 'MERGED', prUrl: url }) },
    );
    fireEvent.mouseEnter(row());
    fireEvent.mouseMove(row());

    const card = await screen.findByTestId('thread-row-details-t1');
    const popup = card.parentElement!;
    expect(popup).toContainElement(screen.getByTestId('thread-row-pr-t1'));
    expect(popup).toHaveTextContent('feat: narrowed snapshots');
    // The chips every list shows a PR and its lines with.
    expect(screen.getByTestId('thread-pr-chip-t1')).toHaveTextContent('#52');
    expect(screen.getByTestId('thread-pr-chip-t1-icon-MERGED')).toBeInTheDocument();
    expect(screen.getByTestId('thread-pr-chip-t1-external')).toHaveAttribute('href', url);
    expect(screen.getByTestId('thread-row-pr-t1')).toHaveTextContent('13·+706-153');
    // How long it has run, not its process id or the second it started.
    expect(screen.getByTestId('thread-job-tooltip-j1')).toHaveTextContent(
      /^bun devRunning · 8 min$/,
    );
    expect(popup).toHaveTextContent('Watchers');
    expect(screen.getByTestId('thread-watcher-w1')).toHaveTextContent('CI of the branch');
    expect(screen.getByTestId('thread-watcher-w2')).toHaveTextContent('Approval of the PR');

    fireEvent.click(screen.getByTestId('thread-pr-title-t1'));
    expect(useGitHubItemViewerStore.getState().target).toMatchObject({ kind: 'pr', number: 52 });
    // What it opened is not left behind the card.
    await waitFor(() => expect(screen.queryByTestId('thread-row-pr-t1')).toBeNull());
    act(() => {
      useGitHubItemViewerStore.getState().close();
      seedBackgroundActivity({});
    });
  });

  test('the card’s PR chip opens the pull request and closes the card', async () => {
    const url = 'https://github.com/acme/app/pull/53';
    renderRow(
      { mode: 'local', branch: 'feat' },
      { gitStatus: status({ prNumber: 53, prState: 'OPEN', prUrl: url }) },
    );
    fireEvent.mouseEnter(row());
    fireEvent.mouseMove(row());
    fireEvent.click(await screen.findByTestId('thread-pr-chip-t1'));
    expect(useGitHubItemViewerStore.getState().target).toMatchObject({ kind: 'pr', number: 53 });
    await waitFor(() => expect(screen.queryByTestId('thread-row-pr-t1')).toBeNull());
    act(() => useGitHubItemViewerStore.getState().close());
  });

  test('a worktree thread shows its own unpushed commits, not its branch', () => {
    renderRow(
      { mode: 'worktree', branch: 'feat/x', baseBranch: 'main', worktreePath: '/wt/feat-x' },
      { gitStatus: status() },
    );
    // The count is for screen readers only.
    expect(screen.getByTestId('thread-git-sync-t1').querySelector('.sr-only')).toHaveTextContent(
      '3',
    );
    expect(row()).not.toHaveTextContent('feat/x');
    expect(row().childElementCount).toBe(1);
  });

  test('a backlog thread is one line too', () => {
    renderRow({ stage: 'backlog', status: 'idle', lastAssistantMessage: undefined });
    expect(row().childElementCount).toBe(1);
  });

  test('a sandbox thread has the cloud icon', () => {
    renderRow({ mode: 'local', runtime: 'sandbox', branch: 'feat/y' });
    const icon = screen.getByTestId('thread-place-t1');
    expect(icon.querySelector('.lucide-cloud')).not.toBeNull();
    expect(icon).toHaveTextContent('powerline.tooltipSandbox');
  });

  test('the project’s icon and name show on a second line, only in a list that mixes projects', () => {
    const { unmount } = renderRow({ mode: 'local', branch: 'main' });
    expect(screen.queryByTestId('thread-place-t1')).not.toBeInTheDocument();
    unmount();
    renderRow(
      { mode: 'local', branch: 'main' },
      { compact: 'with-project', projectColor: '#ff0000' },
    );
    const icon = screen.getByTestId('thread-place-t1');
    expect(icon).toHaveTextContent('funny');
    expect(icon.style.getPropertyValue('--project-color')).toBe('#ff0000');
    expect(icon).toHaveClass('[&>svg]:fill-current');
    expect(row().childElementCount).toBe(2);
    expect(row().lastElementChild).toContainElement(icon);
    expect(row().lastElementChild).toContainElement(screen.getByTestId('thread-project-name-t1'));
    expect(row().firstElementChild).not.toContainElement(icon);
  });

  test('the row’s card has the branch and the changes, and leaves the project out', async () => {
    renderRow({ mode: 'local', branch: 'main' }, { gitStatus: status() });
    fireEvent.mouseEnter(screen.getByTestId('thread-item-t1'));
    fireEvent.mouseMove(screen.getByTestId('thread-item-t1'));
    const details = await screen.findByTestId('thread-row-details-t1');
    // The History graph's chip, in the branch's color; the chip itself is the copy button.
    const branch = screen.getByTestId('thread-row-details-t1-branch');
    expect(branch).toHaveTextContent(/^main$/);
    expect(branch.style.getPropertyValue('--branch-color')).toBe(branchColor('main'));
    expect(branch.parentElement).toBe(screen.getByTestId('thread-row-details-t1-copy'));
    expect(details.querySelector('.lucide-copy')).toBeNull();
    // The list already says the project.
    expect(details).not.toHaveTextContent('funny');
    // The diff chip, as everywhere else.
    const changes = screen.getByTestId('thread-row-changes-t1');
    expect(changes).toHaveTextContent(/^64·\+10-2$/);
    expect(changes.querySelector('[data-slot=badge]')).toHaveTextContent('64·+10-2');
    // How the branch compares with origin is not a thread's fact: the graph says it.
    expect(details).not.toHaveTextContent('threadCard.branch');
    // Publishing and pushing stay in the History graph.
    expect(details.querySelectorAll('button')).toHaveLength(1);
  });

  test('the row’s card shows who made the thread as an icon beside the changes', async () => {
    renderRow(
      { mode: 'worktree', branch: 'feat/x', worktreePath: '/wt/feat-x', createdBy: 'pipeline' },
      { gitStatus: status() },
    );
    fireEvent.mouseEnter(row());
    fireEvent.mouseMove(row());
    const icons = await screen.findByTestId('thread-row-icons-t1');
    expect(screen.getByTestId('thread-row-changes-t1')).toContainElement(icons);
    expect(icons.querySelectorAll('svg')).toHaveLength(1);
    // Its words are its tooltip, and for screen readers.
    expect(icons.querySelector('.sr-only')).toHaveTextContent('thread.createdBy');
  });

  test('the row’s card starts with the thread’s whole title, its command as a chip', async () => {
    renderRow({ title: '/fix-linear the login form', mode: 'local', branch: 'main' });
    fireEvent.mouseEnter(row());
    fireEvent.mouseMove(row());
    const title = await screen.findByTestId('thread-row-title-t1');
    expect(title.parentElement!.firstElementChild).toBe(title);
    expect(title).toHaveTextContent('the login form');
    expect(within(title).getByTestId('thread-title-slash-command')).toBeInTheDocument();
  });

  test('without changes the icons show alone, and no icon draws nothing', async () => {
    const { unmount } = renderRow({ isScratch: true, projectId: '' });
    fireEvent.mouseEnter(row());
    fireEvent.mouseMove(row());
    expect(await screen.findByTestId('thread-row-icon-scratch-t1')).toBeInTheDocument();
    expect(screen.queryByTestId('thread-row-changes-t1')).toBeNull();
    unmount();

    renderRow({ mode: 'local', branch: 'main' });
    fireEvent.mouseEnter(row());
    fireEvent.mouseMove(row());
    expect(await screen.findByTestId('thread-row-details-t1')).toBeInTheDocument();
    expect(screen.queryByTestId('thread-row-icons-t1')).toBeNull();
  });

  test('the row’s card copies the thread’s own branch', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const onSelect = vi.fn();
    renderRow(
      { mode: 'worktree', branch: 'feat/x', baseBranch: 'main', worktreePath: '/wt/feat-x' },
      { gitStatus: status({ hasRemoteBranch: false }), onSelect },
    );
    fireEvent.mouseEnter(row());
    fireEvent.mouseMove(row());
    fireEvent.click(await screen.findByTestId('thread-row-details-t1-copy'));
    expect(writeText).toHaveBeenCalledWith('feat/x');
    expect(onSelect).not.toHaveBeenCalled();
  });

  test('a scratch thread’s card has no branch to copy', async () => {
    renderRow({ isScratch: true, projectId: '', updatedAt: '2026-03-02T12:00:00.000Z' });
    fireEvent.mouseEnter(row());
    fireEvent.mouseMove(row());
    expect(await screen.findByTestId('thread-row-updated-t1')).toBeInTheDocument();
    expect(screen.queryByTestId('thread-row-details-t1-copy')).toBeNull();
  });

  test('the row’s card says when the thread last changed, its last run included', async () => {
    renderRow({
      updatedAt: '2026-03-02T12:00:00.000Z',
      completedAt: '2026-03-05T12:00:00.000Z',
    });
    fireEvent.mouseEnter(screen.getByTestId('thread-item-t1'));
    fireEvent.mouseMove(screen.getByTestId('thread-item-t1'));
    expect(await screen.findByTestId('thread-row-updated-t1')).toHaveAttribute(
      'datetime',
      '2026-03-05T12:00:00.000Z',
    );
  });

  test('the row’s card says how long ago in the short form of the rows', async () => {
    const at = new Date(Date.now() - 3 * 60 * 60_000 - 30_000).toISOString();
    renderRow({ updatedAt: at, completedAt: at });
    fireEvent.mouseEnter(row());
    fireEvent.mouseMove(row());
    const updated = await screen.findByTestId('thread-row-updated-t1');
    expect(updated).toHaveTextContent(mockT('time.hours', { count: 3 }));
    // The time alone: its label is only for screen readers.
    expect(screen.getByText('threadCard.updated')).toHaveClass('sr-only');
    expect(updated).not.toHaveTextContent(String(new Date(at).getFullYear()));
  });

  test('a row that is not compact shows its changes, with the same powerline', () => {
    renderRow({ mode: 'local', branch: 'main' }, { compact: undefined, gitStatus: status() });
    expect(screen.getByTestId('thread-powerline-t1')).toHaveTextContent('funny');
    expect(screen.getByTestId('thread-powerline-t1')).not.toHaveTextContent('main');
    expect(screen.getByTestId('thread-git-dirty-t1')).toHaveTextContent('64');
  });
});
