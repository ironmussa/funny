/**
 * The thread row shows the GitHub Actions runs working on its branch, like its
 * running commands: an icon, the count when there are several, and each run
 * in the popover a click opens. Only for a thread whose branch has an open pull request.
 */
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { ActionRun, ActionRunsPage, GitStatusInfo, PRDetail } from '@funny/shared';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

const githubActionRuns = vi.fn();
mock.module('@/lib/api/github', () => ({ githubApi: { githubActionRuns } }));

const { ThreadActionRunsIndicator, ThreadActionRunsList, formatElapsed } =
  await import('@/components/thread/ThreadActionRunsIndicator');
const { activeRunsOfBranch, mergeQueuePullRequest } = await import('@/data/github-actions/queries');
const { seedPR } = await import('@/data/pull-requests/queries');
const { buildThread } = await import('@/data/threads/testing');
const { followsActionRuns } = await import('@/lib/thread-variant');

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const run = (over: Partial<ActionRun>): ActionRun =>
  ({
    id: 1,
    name: 'CI',
    display_title: 'feat: repeat',
    event: 'pull_request',
    status: 'in_progress',
    conclusion: null,
    head_branch: 'feat/repeat',
    html_url: 'https://github.com/o/r/actions/runs/1',
    created_at: minutesAgo(5),
    run_started_at: minutesAgo(4),
    ...over,
  }) as ActionRun;

const page = (runs: ActionRun[]): ActionRunsPage => ({
  runs,
  total_count: runs.length,
  hasMore: false,
});

const thread = buildThread({
  id: 't1',
  projectId: 'p1',
  mode: 'worktree',
  branch: 'feat/repeat',
  stage: 'review',
});
const openPr = { prState: 'OPEN', prNumber: 7 } as GitStatusInfo;

beforeEach(() => {
  installTestDataLayer();
  githubActionRuns.mockReset();
});
afterEach(() => resetTestDataLayer());

describe('activeRunsOfBranch', () => {
  test("keeps the branch's runs that have not ended, oldest first", () => {
    const runs = activeRunsOfBranch(
      page([
        run({ id: 1, created_at: minutesAgo(1) }),
        run({ id: 2, status: 'completed', conclusion: 'success' }),
        run({ id: 3, head_branch: 'main' }),
        run({ id: 4, status: 'queued', created_at: minutesAgo(9) }),
      ]),
      'feat/repeat',
    );
    expect(runs.map((r) => r.id)).toEqual([4, 1]);
  });
});

describe('the merge queue', () => {
  const queueBranch = 'gh-readonly-queue/master/pr-7-84715e24d9c01fe8e19b3d0649792f88fda471ac';

  test('reads the pull request a queue branch tests', () => {
    expect(mergeQueuePullRequest(queueBranch)).toBe(7);
    expect(mergeQueuePullRequest('gh-readonly-queue/release/2.x/pr-12-abc123')).toBe(12);
    expect(mergeQueuePullRequest('feat/pr-7-abc')).toBeNull();
    expect(mergeQueuePullRequest(null)).toBeNull();
  });

  // Once its pull request is queued, the thread's CI goes on on GitHub's own
  // branch: the row keeps showing it until the queue is done.
  test("counts the queue's runs for the thread's pull request, and no other", () => {
    const runs = page([
      run({ id: 1, head_branch: queueBranch }),
      run({ id: 2, head_branch: 'gh-readonly-queue/master/pr-8-abc123' }),
      run({ id: 3, head_branch: queueBranch, status: 'completed', conclusion: 'success' }),
    ]);
    expect(activeRunsOfBranch(runs, 'feat/repeat', 7).map((r) => r.id)).toEqual([1]);
    expect(activeRunsOfBranch(runs, 'feat/repeat')).toEqual([]);
  });
});

describe('followsActionRuns', () => {
  test('only a thread with git, a branch and an open pull request, not done', () => {
    expect(followsActionRuns(thread, openPr)).toBe(true);
    expect(followsActionRuns(thread, { prState: 'MERGED' } as GitStatusInfo)).toBe(false);
    expect(followsActionRuns(thread, undefined)).toBe(false);
    expect(followsActionRuns({ ...thread, stage: 'done' }, openPr)).toBe(false);
    expect(followsActionRuns({ ...thread, isScratch: true, projectId: '' }, openPr)).toBe(false);
  });
});

describe('ThreadActionRunsIndicator', () => {
  const renderIndicator = (gitStatus: GitStatusInfo | undefined) =>
    render(<ThreadActionRunsIndicator thread={thread} gitStatus={gitStatus} />);

  test('shows the count of running runs', async () => {
    githubActionRuns.mockReturnValue(
      okAsync(
        page([
          run({ id: 11, name: 'CI' }),
          run({ id: 12, name: 'E2E Tests', status: 'queued', run_started_at: null }),
          run({ id: 13, status: 'completed', conclusion: 'success' }),
        ]),
      ),
    );
    renderIndicator(openPr);

    const chip = await screen.findByTestId('thread-action-runs-indicator-t1');
    // One request for the project's runs, every branch: rows share it.
    expect(githubActionRuns).toHaveBeenCalledWith('p1', { branch: null });
    expect(screen.getByTestId('thread-action-runs-count-t1')).toHaveTextContent('×2');
    expect(chip).toHaveAttribute('aria-label', '2 GitHub Actions runs in progress');
  });

  test('a click, not a hover, names each run without opening the thread', async () => {
    githubActionRuns.mockReturnValue(
      okAsync(
        page([
          run({ id: 11, name: 'CI' }),
          run({ id: 12, name: 'E2E Tests', status: 'queued', run_started_at: null }),
        ]),
      ),
    );
    const onRowClick = vi.fn();
    render(
      <div onClick={onRowClick}>
        <ThreadActionRunsIndicator thread={thread} gitStatus={openPr} />
      </div>,
    );
    const chip = await screen.findByTestId('thread-action-runs-indicator-t1');
    fireEvent.pointerEnter(chip);
    fireEvent.mouseEnter(chip);
    expect(screen.queryByTestId('thread-action-runs-popover-t1')).toBeNull();

    fireEvent.click(chip);
    expect(await screen.findByTestId('thread-action-runs-popover-t1')).toBeInTheDocument();
    expect(onRowClick).not.toHaveBeenCalled();
    expect(screen.getByTestId('thread-action-run-11')).toHaveTextContent('CI · feat: repeat');
    expect(screen.getByTestId('thread-action-run-11')).toHaveTextContent('Running · 4 min');
    expect(screen.getByTestId('thread-action-run-12')).toHaveTextContent('Queued · 5 min');
    const icon = (id: number) =>
      screen.getByTestId(`thread-action-run-${id}`).querySelector('[data-check-state]');
    expect(icon(11)).toHaveAttribute('data-check-state', 'in_progress');
    expect(icon(12)).toHaveAttribute('data-check-state', 'queued');
  });

  test('nothing when no run is going', async () => {
    githubActionRuns.mockReturnValue(
      okAsync(page([run({ status: 'completed', conclusion: 'success' })])),
    );
    renderIndicator(openPr);
    await waitFor(() => expect(githubActionRuns).toHaveBeenCalled());
    expect(screen.queryByTestId('thread-action-runs-indicator-t1')).toBeNull();
  });

  test('no request for a thread without an open pull request', async () => {
    renderIndicator(undefined);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(githubActionRuns).not.toHaveBeenCalled();
    expect(screen.queryByTestId('thread-action-runs-indicator-t1')).toBeNull();
  });
});

// The card shows the pull request's title just above its runs.
test("in the row's card a run does not repeat the pull request's title, only one of its own", async () => {
  seedPR('p1', 7, { detail: { number: 7, title: 'feat: repeat' } as PRDetail });
  githubActionRuns.mockReturnValue(
    okAsync(page([run({ id: 11 }), run({ id: 12, display_title: 'Merge pull request #7' })])),
  );
  render(<ThreadActionRunsList thread={thread} gitStatus={openPr} />);
  expect(await screen.findByTestId('thread-action-run-11')).toHaveTextContent(
    /^CIRunning · 4 min$/,
  );
  expect(screen.getByTestId('thread-action-run-12')).toHaveTextContent(
    'CI · Merge pull request #7',
  );
});

describe('formatElapsed', () => {
  test.each([
    [45_000, '45 s'],
    [3 * 60_000, '3 min'],
    [72 * 60_000, '1 h 12 min'],
  ])('%d ms reads %s', (ms, text) => {
    expect(formatElapsed(ms)).toBe(text);
  });
});
