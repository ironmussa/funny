/**
 * The figures beside the user's avatar: what is going on in the picked
 * projects (or in every one), each opening the list behind it.
 */
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { ActionRun, MergeQueueView } from '@funny/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { errAsync, okAsync } from 'neverthrow';
import { useLocation } from 'react-router-dom';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';
import { mockT } from '../helpers/mock-i18n';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
/** As stored for a prompt with an attachment; it reads "asking" and a count of files. */
const ATTACHED_TITLE = '<referenced-files>\n<file path="a.csv" />\n</referenced-files>\n\nasking';
const githubActionRuns = vi.fn();
const githubMergeQueue = vi.fn();
mock.module('@/lib/api/github', () => ({ githubApi: { githubActionRuns, githubMergeQueue } }));
const projectGetRemoteUrl = vi.fn();
mock.module('@/lib/api/git', () => ({ gitApi: { projectGetRemoteUrl } }));

const { LiveStats } = await import('@/components/app-toolbar/LiveStats');
const { TooltipProvider } = await import('@/components/ui/tooltip');
const { buildProject, seedProjects } = await import('@/data/projects/testing');
const { buildThread, seedProjectThreads } = await import('@/data/threads/testing');
const { takePendingGridOpen, useGridThreadOpener } =
  await import('@/components/live-columns/grid-thread-opener');
const { useSidebarProjectStore } = await import('@/stores/sidebar-project-store');
const { renderWithProviders } = await import('../helpers/render');

const REMOTES: Record<string, string | null> = {
  p1: 'git@github.com:o/r.git',
  // The same repository, checked out twice.
  p2: 'https://github.com/O/r',
  p3: null,
};

const run = (id: number, status: ActionRun['status']) =>
  ({
    id,
    name: 'CI',
    display_title: `run ${id}`,
    status,
    conclusion: status === 'completed' ? 'success' : null,
    html_url: `https://github.com/o/r/actions/runs/${id}`,
    created_at: '2026-12-26T00:00:00.000Z',
  }) as ActionRun;

const queue = (over: Partial<MergeQueueView> = {}): MergeQueueView => ({
  branch: 'master',
  enabled: true,
  url: null,
  entries: [
    {
      position: 1,
      estimatedSecondsToMerge: 600,
      checksState: 'pending',
      pr: { number: 7, title: 'Fix it', url: 'https://github.com/o/r/pull/7' },
    } as MergeQueueView['entries'][number],
  ],
  ...over,
});

function LocationProbe() {
  return <span data-testid="location">{useLocation().pathname}</span>;
}
const show = () =>
  renderWithProviders(
    <TooltipProvider>
      <LiveStats />
      <LocationProbe />
    </TooltipProvider>,
    { route: '/', threadId: null },
  );
const stat = (id: string) => screen.getByTestId(`live-stats-${id}`);

beforeEach(() => {
  installTestDataLayer();
  useSidebarProjectStore.getState().setProjectIds([]);
  seedProjects(['p1', 'p2', 'p3'].map((id) => buildProject({ id, name: `Project ${id}` })));
  seedProjectThreads({
    p1: [
      buildThread({ id: 't1', projectId: 'p1', title: 'Working', status: 'running' }),
      buildThread({
        id: 't2',
        projectId: 'p1',
        title: ATTACHED_TITLE,
        status: 'waiting',
        mode: 'worktree',
        branch: 'fix/login',
      }),
      buildThread({ id: 't3', projectId: 'p1', status: 'completed' }),
    ],
    p3: [buildThread({ id: 't4', projectId: 'p3', status: 'setting_up' })],
  });
  projectGetRemoteUrl
    .mockReset()
    .mockImplementation((id: string) => okAsync({ remoteUrl: REMOTES[id] }));
  githubActionRuns.mockReset().mockImplementation(() =>
    okAsync({
      runs: [run(1, 'in_progress'), run(2, 'queued'), run(3, 'completed')],
      total_count: 3,
      hasMore: false,
    }),
  );
  githubMergeQueue.mockReset().mockImplementation(() => okAsync(queue()));
});
afterEach(() => {
  useGridThreadOpener.getState().setOpen(null);
  takePendingGridOpen();
  useSidebarProjectStore.getState().setProjectIds([]);
  resetTestDataLayer();
});

describe('LiveStats', () => {
  test('counts every project, and a repository checked out twice once', async () => {
    show();
    await waitFor(() => expect(stat('actions')).toHaveTextContent(/^2$/));
    expect(stat('merge-queue')).toHaveTextContent(/^1$/);
    expect(stat('threads')).toHaveTextContent(/^2$/);
    expect(stat('waiting')).toHaveTextContent(/^1$/);
    expect(githubActionRuns).toHaveBeenCalledTimes(1);
    expect(githubMergeQueue).toHaveBeenCalledTimes(1);
  });

  test('follows the project filter, and asks GitHub nothing for a project not on it', async () => {
    useSidebarProjectStore.getState().setProjectIds(['p3']);
    show();
    await waitFor(() => expect(projectGetRemoteUrl).toHaveBeenCalledTimes(1));
    expect(stat('threads')).toHaveTextContent(/^1$/);
    expect(screen.queryByTestId('live-stats-waiting')).toBeNull();
    expect(screen.queryByTestId('live-stats-actions')).toBeNull();
    expect(githubActionRuns).not.toHaveBeenCalled();
  });

  test('shows no queue where the repository has none, nor when it cannot be read', async () => {
    githubMergeQueue.mockImplementation(() => okAsync(queue({ enabled: false, entries: [] })));
    const { unmount } = show();
    await waitFor(() => expect(stat('actions')).toHaveTextContent(/^2$/));
    expect(screen.queryByTestId('live-stats-merge-queue')).toBeNull();
    unmount();

    installTestDataLayer();
    seedProjects([buildProject({ id: 'p1' })]);
    githubMergeQueue.mockImplementation(() => errAsync({ type: 'INTERNAL', message: 'no' }));
    show();
    await waitFor(() => expect(stat('actions')).toHaveTextContent(/^2$/));
    expect(screen.queryByTestId('live-stats-merge-queue')).toBeNull();
  });

  test('a figure opens its list, and a thread of the list opens', async () => {
    show();
    fireEvent.click(stat('waiting'));
    const row = await screen.findByTestId('live-stats-thread-t2');
    // The title over the thread's powerline, as in the other thread lists.
    expect(row).toHaveTextContent(/^asking1Project p1\/fix\/login$/);
    expect(screen.getByTestId('powerline-segment-project').querySelector('svg')).not.toBeNull();
    fireEvent.click(row);
    // No grid on screen: the grid view opens, with the thread waiting for it.
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/threads$/);
    expect(takePendingGridOpen()).toBe('t2');
  });

  test('a thread of the list opens in the grid that is shown, without leaving it', async () => {
    const openInGrid = vi.fn();
    useGridThreadOpener.getState().setOpen(openInGrid);
    show();
    fireEvent.click(stat('threads'));
    fireEvent.click(await screen.findByTestId('live-stats-thread-t1'));
    expect(openInGrid).toHaveBeenCalledWith('t1');
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/);
  });

  test('a command in a title is a chip, as in the sidebar, and Enter opens the thread', async () => {
    seedProjectThreads({
      p1: [
        buildThread({
          id: 't5',
          projectId: 'p1',
          title: '/improve-from-telemetry',
          status: 'running',
        }),
      ],
    });
    show();
    fireEvent.click(stat('threads'));
    const row = await screen.findByTestId('live-stats-thread-t5');
    expect(within(row).getByTestId('thread-title-slash-command')).toHaveTextContent(
      /^improve-from-telemetry$/,
    );
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(takePendingGridOpen()).toBe('t5');
  });

  test('the runs and the queued pull requests link to GitHub', async () => {
    show();
    await waitFor(() => expect(stat('actions')).toHaveTextContent(/^2$/));
    fireEvent.click(stat('actions'));
    expect(await screen.findByTestId('live-stats-run-1')).toHaveAttribute(
      'href',
      'https://github.com/o/r/actions/runs/1',
    );
    expect(screen.queryByTestId('live-stats-run-3')).toBeNull();
    fireEvent.click(stat('merge-queue'));
    expect(await screen.findByTestId('live-stats-pr-7')).toHaveTextContent('#7 Fix it~10m');
  });
});
