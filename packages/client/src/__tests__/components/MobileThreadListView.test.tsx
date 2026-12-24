import { beforeEach, expect, test, vi, mock } from 'bun:test';

import type { Thread } from '@funny/shared';
import { act, fireEvent, screen } from '@testing-library/react';

import { ThreadListView } from '@/components/mobile/ThreadListView';
import { seedGitStatus } from '@/data/git-status/testing';
import { buildProject, withProjects } from '@/data/projects/testing';
import { buildThread, seedThreadIndex } from '@/data/threads/testing';
import { useAppStore } from '@/stores/app-store';
import { useMobileThreadFilterStore } from '@/stores/mobile-thread-filter-store';
import { useThreadStore } from '@/stores/thread-store';

import { mockT } from '../helpers/mock-i18n';
import { renderWithProviders } from '../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: mockT,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

mock.module('@tanstack/react-virtual', () => ({
  useVirtualizer: ({
    count,
    estimateSize,
    getItemKey,
  }: {
    count: number;
    estimateSize: () => number;
    getItemKey: (index: number) => string | number;
  }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        key: getItemKey(index),
        start: index * estimateSize(),
      })),
    getTotalSize: () => count * estimateSize(),
    measureElement: vi.fn(),
    scrollToIndex: vi.fn(),
  }),
}));

const { threads } = (() => ({ threads: new Array<Thread>() }))();
mock.module('@/lib/thread-selectors', () => ({ useThreadsForProject: () => threads }));

const ensureStatus = (() => vi.fn())();
const actualDataGitStatusActions = { ...(await import('@/data/git-status/actions')) };
mock.module('@/data/git-status/actions', () => ({
  ...actualDataGitStatusActions,
  ensureStatusForThreads: ensureStatus,
}));
beforeEach(() => {
  useMobileThreadFilterStore.setState({ filter: 'active' });
  threads.splice(
    0,
    threads.length,
    buildThread({
      id: 'thread-1',
      projectId: 'project-1',
      title: 'Hola',
      branch: 'main',
      provider: 'claude-sdk',
      createdAt: new Date(Date.now() - 3600000).toISOString(),
      lastAssistantMessage: 'Resumen del trabajo realizado',
    }),
  );
  useAppStore.setState(
    withProjects({
      projects: [buildProject({ id: 'project-1', name: 'goliiive-cashless', path: '/repo' })],
      loadThreadsForProject: vi.fn(),
    }),
  );
  seedGitStatus({
    statusByBranch: {},
    threadToBranchKey: {},
  });
});

test('shows desktop metadata on mobile and updates the git state when git status arrives', () => {
  const onSelectThread = vi.fn();
  renderWithProviders(
    <ThreadListView
      projectId="project-1"
      onSelectThread={onSelectThread}
      onBack={vi.fn()}
      onNewThread={vi.fn()}
      onSearch={vi.fn()}
      onSettings={vi.fn()}
    />,
  );

  // The row shows its project as one chip; the branch is in the chip's tooltip.
  expect(screen.getByTestId('thread-powerline-thread-1')).toHaveTextContent('goliiive-cashless');
  // The row no longer shows the agent's last message.
  expect(screen.queryByText('Resumen del trabajo realizado')).toBeNull();
  const row = screen.getByTestId('thread-item-thread-1').parentElement!;
  const time = screen.getByTestId('thread-rest-thread-1');
  expect(time).toBeVisible();
  expect(time.textContent).toBeTruthy();
  expect(time.className).not.toContain('hidden');
  expect(ensureStatus).toHaveBeenCalledWith([threads[0]], expect.anything());

  act(() =>
    seedGitStatus({
      statusByBranch: {
        'project-1:main': {
          threadId: 'thread-1',
          branchKey: 'project-1:main',
          state: 'dirty',
          dirtyFileCount: 2,
          linesAdded: 12,
          linesDeleted: 3,
          unpushedCommitCount: 0,
          unpulledCommitCount: 0,
          hasRemoteBranch: true,
          isMergedIntoBase: false,
        },
      },
      threadToBranchKey: { 'thread-1': 'project-1:main' },
    }),
  );
  // The row shows the git state as an icon with the dirty-file count; the
  // +/- line stats live in its tooltip.
  expect(screen.getByTestId('thread-git-dirty-thread-1')).toHaveTextContent('2');
  fireEvent.click(screen.getByTestId('thread-item-thread-1'));
  expect(onSelectThread).toHaveBeenCalledWith('thread-1');
  expect(row.querySelector('button button')).toBeNull();
});

function renderList() {
  renderWithProviders(
    <ThreadListView
      projectId="project-1"
      onSelectThread={vi.fn()}
      onBack={vi.fn()}
      onNewThread={vi.fn()}
      onSearch={vi.fn()}
      onSettings={vi.fn()}
    />,
  );
}

test('shows the active threads by default and the done ones through the filter', async () => {
  threads.push(buildThread({ id: 'thread-done', projectId: 'project-1', stage: 'done' }));
  renderList();

  expect(screen.getByTestId('thread-item-thread-1')).toBeInTheDocument();
  expect(screen.queryByTestId('thread-item-thread-done')).toBeNull();

  fireEvent.click(screen.getByTestId('mobile-thread-filter'));
  fireEvent.click(await screen.findByTestId('mobile-thread-filter-done'));
  expect(screen.getByTestId('thread-item-thread-done')).toBeInTheDocument();
  expect(screen.queryByTestId('thread-item-thread-1')).toBeNull();

  act(() => useMobileThreadFilterStore.getState().setFilter('all'));
  expect(screen.getByTestId('thread-item-thread-1')).toBeInTheDocument();
  expect(screen.getByTestId('thread-item-thread-done')).toBeInTheDocument();
});

test('asks once for the next page when no loaded thread matches the filter', async () => {
  const loadMoreThreads = vi.fn(async () => {});
  useThreadStore.setState({ loadMoreThreads });
  threads.splice(0, 1, buildThread({ id: 'thread-done', projectId: 'project-1', stage: 'done' }));
  seedThreadIndex({
    threadIdsByProject: { 'project-1': ['thread-done'] },
    threadTotalByProject: { 'project-1': 60 },
  });
  renderList();

  // The page brings nothing new, as when the request fails.
  await act(async () => {});
  expect(loadMoreThreads).toHaveBeenCalledTimes(1);
  expect(loadMoreThreads).toHaveBeenCalledWith('project-1');
});
