import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import type { ActionJob, ActionRun, CICheck } from '@funny/shared';
import { fireEvent, screen } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import { ActionsTab } from '@/components/ActionsTab';
import { createDataLayer } from '@/data/data-layer';
import { seedProjectCurrentBranches } from '@/data/projects/testing';
import { seedPR } from '@/data/pull-requests/queries';
import { getDataLayer, replaceDataLayer } from '@/data/runtime';
import { sortChecks } from '@/lib/ci-checks';
import {
  canRerunFailed,
  formatActionDuration,
  repoActionsUrl,
  runDurationMs,
} from '@/lib/github-actions';

import { buildPRDetail } from '../helpers/builders-components';
import { mockT } from '../helpers/mock-i18n';
import { flushAsyncUpdates, renderWithProviders } from '../helpers/render';

const api = (() => ({
  githubPRDetail: vi.fn(),
  githubActionRuns: vi.fn(),
  githubActionJobs: vi.fn(),
  githubActionJobLog: vi.fn(),
  githubRerunFailedJobs: vi.fn(),
  githubDeleteActionRun: vi.fn(),
}))();

mock.module('@/lib/api/github', () => ({
  githubApi: { ...api, githubPRThreads: vi.fn() },
}));

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

mock.module('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function check(id: number, status: CICheck['status'], conclusion: CICheck['conclusion']): CICheck {
  return {
    id,
    name: `check-${id}`,
    status,
    conclusion,
    html_url: null,
    started_at: null,
    completed_at: null,
    app_name: null,
  };
}

const CHECKS = [
  check(1, 'completed', 'success'),
  check(2, 'in_progress', null),
  check(3, 'completed', 'failure'),
];

const DETAIL = buildPRDetail({
  checks: CHECKS,
  checks_passed: 1,
  checks_failed: 1,
  checks_pending: 1,
  review_decision: null,
  mergeable_state: 'mergeable',
  merged: false,
});

function run(id: number, overrides: Partial<ActionRun> = {}): ActionRun {
  return {
    id,
    name: 'CI',
    display_title: `run ${id}`,
    run_number: id,
    run_attempt: 1,
    event: 'push',
    status: 'completed',
    conclusion: 'success',
    head_branch: 'feat/x',
    head_sha: 'abcdef1234',
    html_url: `https://github.com/acme/repo/actions/runs/${id}`,
    actor: null,
    pull_request_number: null,
    created_at: '2026-11-19T10:00:00Z',
    run_started_at: '2026-11-19T10:00:00Z',
    updated_at: '2026-11-19T10:03:04Z',
    ...overrides,
  };
}

const FAILED_JOB: ActionJob = {
  id: 70,
  name: 'test',
  status: 'completed',
  conclusion: 'failure',
  html_url: null,
  started_at: '2026-11-19T10:00:00Z',
  completed_at: '2026-11-19T10:01:00Z',
  steps: [
    {
      number: 1,
      name: 'Set up job',
      status: 'completed',
      conclusion: 'success',
      started_at: null,
      completed_at: null,
    },
    {
      number: 2,
      name: 'Run tests',
      status: 'completed',
      conclusion: 'failure',
      started_at: null,
      completed_at: null,
    },
  ],
};

const RUNS = [run(1), run(2, { conclusion: 'failure' })];

// cmdk (the multi-select filters) scrolls the active option into view; happy-dom has no layout.
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};

/** Picks a Select option the way a pointer does (base-ui selects on pointer up). */
async function pickOption(triggerId: string, optionId: string) {
  fireEvent.click(screen.getByTestId(triggerId));
  const option = await screen.findByTestId(optionId);
  fireEvent.pointerDown(option, { pointerType: 'mouse', button: 0 });
  fireEvent.mouseDown(option, { button: 0 });
  fireEvent.pointerUp(option, { pointerType: 'mouse', button: 0 });
  fireEvent.mouseUp(option, { button: 0 });
  fireEvent.click(option);
}

function renderTab(props: Partial<Parameters<typeof ActionsTab>[0]> = {}) {
  return renderWithProviders(
    <ActionsTab projectId="project-1" currentBranch="feat/x" visible {...props} />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  replaceDataLayer(createDataLayer({ userId: null }));
  // The branch picker's listing, so it does not request it.
  seedProjectCurrentBranches({ 'project-1': 'feat/x' });
  api.githubActionRuns.mockReturnValue(okAsync({ runs: RUNS, total_count: 2, hasMore: false }));
  api.githubActionJobs.mockReturnValue(okAsync({ jobs: [FAILED_JOB] }));
  api.githubActionJobLog.mockReturnValue(
    okAsync({ lines: ['boom', '\x1b[31mError: exit 1\x1b[0m'], truncated: false }),
  );
  api.githubRerunFailedJobs.mockReturnValue(okAsync({ ok: true }));
});

describe('ActionsTab', () => {
  test("lists every branch's runs by default, then one branch's", async () => {
    renderTab();
    await flushAsyncUpdates();

    expect(api.githubActionRuns).toHaveBeenCalledWith('project-1', { branch: null });
    expect(screen.getByTestId('actions-filter-branch')).toHaveTextContent('All branches');
    expect(screen.getByTestId('actions-run-1')).toBeTruthy();
    expect(screen.getByTestId('actions-run-2')).toBeTruthy();

    // The picker lists the branches by name, the pane's first.
    await pickOption('actions-filter-branch', 'actions-filter-branch-option-feat/x');
    await flushAsyncUpdates();

    expect(api.githubActionRuns).toHaveBeenLastCalledWith('project-1', { branch: 'feat/x' });
    expect(screen.getByTestId('actions-filter-branch')).toHaveTextContent('feat/x');

    await pickOption('actions-filter-branch', 'actions-filter-branch-all');
    await flushAsyncUpdates();

    // Every branch's runs are still cached, so nothing is asked again.
    expect(api.githubActionRuns).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('actions-filter-branch')).toHaveTextContent('All branches');
    expect(screen.getByTestId('actions-run-1')).toBeTruthy();
  });

  test('the filters narrow the loaded runs by state, workflow, trigger and person, and Clear resets them', async () => {
    const octo = { login: 'octocat', avatar_url: 'https://x/a.png' };
    api.githubActionRuns.mockReturnValue(
      okAsync({
        runs: [
          run(1, { name: 'CI', event: 'push', actor: octo }),
          run(2, { name: 'CI', event: 'push', conclusion: 'failure' }),
          run(3, { name: 'Security Audit', event: 'schedule' }),
        ],
        total_count: 3,
        hasMore: false,
      }),
    );
    renderTab();
    await flushAsyncUpdates();

    fireEvent.click(screen.getByTestId('actions-filters'));
    await pickOption('actions-filter-status', 'actions-filter-status-failed');
    await flushAsyncUpdates();
    expect(screen.queryByTestId('actions-run-1')).toBeNull();
    expect(screen.getByTestId('actions-run-2')).toBeTruthy();
    expect(screen.queryByTestId('actions-run-3')).toBeNull();
    expect(screen.getByTestId('actions-search-count')).toHaveTextContent('1/3');

    fireEvent.click(screen.getByTestId('actions-filter-clear'));
    fireEvent.click(screen.getByTestId('actions-filters'));
    fireEvent.click(await screen.findByTestId('actions-filter-event'));
    fireEvent.click(await screen.findByTestId('actions-filter-event-option-schedule'));
    await flushAsyncUpdates();
    expect(screen.queryByTestId('actions-run-1')).toBeNull();
    expect(screen.getByTestId('actions-run-3')).toBeTruthy();

    fireEvent.click(screen.getByTestId('actions-filter-clear'));
    expect(screen.getByTestId('actions-run-1')).toBeTruthy();
    expect(screen.getByTestId('actions-run-2')).toBeTruthy();
    expect(screen.getByTestId('actions-run-3')).toBeTruthy();
    expect(screen.queryByTestId('actions-filter-clear')).toBeNull();
  });

  test('the search row narrows the loaded runs by any part of their title, workflow or branch', async () => {
    api.githubActionRuns.mockReturnValue(
      okAsync({
        runs: [
          run(1, { display_title: 'fix: gemini adapter', name: 'CI' }),
          run(2, { display_title: 'docs', name: 'Security Audit' }),
        ],
        total_count: 2,
        hasMore: false,
      }),
    );
    renderTab();
    await flushAsyncUpdates();

    fireEvent.change(screen.getByTestId('actions-search-input'), { target: { value: 'gemi' } });
    expect(screen.getByTestId('actions-run-1')).toBeTruthy();
    expect(screen.queryByTestId('actions-run-2')).toBeNull();
    expect(screen.getByTestId('actions-search-count')).toHaveTextContent('1/2');

    fireEvent.change(screen.getByTestId('actions-search-input'), { target: { value: 'audit' } });
    expect(screen.queryByTestId('actions-run-1')).toBeNull();
    expect(screen.getByTestId('actions-run-2')).toBeTruthy();

    fireEvent.click(screen.getByTestId('actions-search-close'));
    expect(screen.getByTestId('actions-run-1')).toBeTruthy();
    expect(screen.getByTestId('actions-run-2')).toBeTruthy();
  });

  test('without a branch it lists every branch', async () => {
    renderTab({ currentBranch: undefined });
    await flushAsyncUpdates();
    expect(api.githubActionRuns).toHaveBeenCalledWith('project-1', { branch: null });
  });

  test('Refresh fetches the runs even while the rate limit pauses polling', async () => {
    getDataLayer().queryClient.setQueryData(['github-rate-limited'], true);
    renderTab();
    await flushAsyncUpdates();
    expect(api.githubActionRuns).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('actions-refresh'));
    await flushAsyncUpdates();

    expect(api.githubActionRuns).toHaveBeenCalledWith('project-1', { branch: null });
    // A successful answer lifts the pause.
    expect<unknown>(getDataLayer().queryClient.getQueryData(['github-rate-limited'])).toBe(false);
  });

  test('a run shows its number and commit as GitHub links, its trigger, actor, branch and timing', async () => {
    api.githubActionRuns.mockReturnValue(
      okAsync({
        runs: [
          run(3, {
            name: 'Security Audit',
            run_number: 1976,
            event: 'pull_request',
            pull_request_number: 650,
            actor: { login: 'octocat', avatar_url: 'https://x/a.png' },
          }),
        ],
        total_count: 1,
        hasMore: false,
      }),
    );
    renderTab();
    await flushAsyncUpdates();

    const trigger = screen.getByTestId('actions-run-trigger-3');
    expect(trigger.textContent).toContain('Security Audit: Pull request');
    // The PR and the actor are the Pull Requests list's chips.
    expect(screen.getByTestId('actions-run-pr-3')).toHaveTextContent('#650');
    const actor = screen.getByTestId('actions-run-actor-3');
    expect(actor).toHaveTextContent('octocat');
    expect(actor).toHaveAttribute('href', 'https://github.com/octocat');
    // The run number is a chip at the start of the title, a link to the run.
    const number = screen.getByTestId('actions-run-number-3');
    expect(number).toHaveAttribute('href', 'https://github.com/acme/repo/actions/runs/3');
    expect(number).toHaveTextContent('#1976');
    // The commit is a chip by the branch, a link to the commit.
    const commit = screen.getByTestId('actions-run-commit-3');
    expect(commit).toHaveAttribute('href', 'https://github.com/acme/repo/commit/abcdef1234');
    expect(commit).toHaveTextContent('abcdef1');
    const pr = screen.getByTestId('actions-run-pr-3');
    const prLink = screen.getByTestId('actions-run-pr-3-external');
    expect(prLink).toHaveAttribute('href', 'https://github.com/acme/repo/pull/650');
    expect(prLink).toHaveAttribute('target', '_blank');
    // When it ended and how long it took (10:00:00 → 10:03:04), at the right edge.
    expect(screen.getByTestId('actions-run-timing-3')).toHaveTextContent('3m 4s');
    // The link is not inside the button that expands the run.
    expect(screen.getByTestId('actions-run-title-3')).not.toContainElement(pr);
    fireEvent.click(pr);
    expect(api.githubActionJobs).not.toHaveBeenCalled();
  });

  test('a scheduled run names no actor', async () => {
    api.githubActionRuns.mockReturnValue(
      okAsync({
        runs: [run(4, { event: 'schedule', actor: { login: 'bot', avatar_url: '' } })],
        total_count: 1,
        hasMore: false,
      }),
    );
    renderTab();
    await flushAsyncUpdates();
    expect(screen.getByTestId('actions-run-trigger-4').textContent).toBe('CI: Scheduled');
  });

  test('deletes a finished run after confirming, and drops it from the list', async () => {
    api.githubDeleteActionRun.mockReturnValue(okAsync({ ok: true }));
    renderTab();
    await flushAsyncUpdates();

    fireEvent.click(screen.getByTestId('actions-run-menu-1'));
    fireEvent.click(await screen.findByTestId('actions-run-delete-1'));
    await flushAsyncUpdates();
    expect(api.githubDeleteActionRun).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId('confirm-dialog-confirm'));
    await flushAsyncUpdates();

    expect(api.githubDeleteActionRun).toHaveBeenCalledWith('project-1', 1);
    expect(screen.queryByTestId('actions-run-1')).toBeNull();
  });

  test('offers no delete on a running run, nor to a read-only viewer', async () => {
    api.githubActionRuns.mockReturnValue(
      okAsync({
        runs: [run(1), run(5, { status: 'in_progress', conclusion: null })],
        total_count: 2,
        hasMore: false,
      }),
    );
    const { unmount } = renderTab();
    await flushAsyncUpdates();
    // Nothing to offer: no ⋮ at all, the timing stays.
    expect(screen.queryByTestId('actions-run-menu-5')).toBeNull();
    expect(screen.getByTestId('actions-run-timing-5')).toBeInTheDocument();
    unmount();

    renderTab({ readOnly: true });
    await flushAsyncUpdates();
    expect(screen.queryByTestId('actions-run-menu-1')).toBeNull();
  });

  test("a hidden tab does not fetch an expanded run's jobs", async () => {
    const { rerender } = renderTab();
    await flushAsyncUpdates();
    rerender(<ActionsTab projectId="project-1" currentBranch="feat/x" visible={false} />);
    fireEvent.click(screen.getByTestId('actions-run-toggle-2'));
    await flushAsyncUpdates();
    expect(api.githubActionJobs).not.toHaveBeenCalled();
  });

  test('offers a re-run only on a failed run, and not to a read-only viewer', async () => {
    const { unmount } = renderTab();
    await flushAsyncUpdates();
    fireEvent.click(screen.getByTestId('actions-run-menu-1'));
    await screen.findByTestId('actions-run-delete-1');
    expect(screen.queryByTestId('actions-run-rerun-1')).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await flushAsyncUpdates();

    fireEvent.click(screen.getByTestId('actions-run-menu-2'));
    fireEvent.click(await screen.findByTestId('actions-run-rerun-2'));
    await flushAsyncUpdates();
    expect(api.githubRerunFailedJobs).toHaveBeenCalledWith('project-1', 2);
    unmount();

    renderTab({ readOnly: true });
    await flushAsyncUpdates();
    expect(screen.queryByTestId('actions-run-menu-2')).toBeNull();
    expect(screen.queryByTestId('actions-run-rerun-2')).toBeNull();
  });

  test("expanding a run shows its jobs, every step of a failed job and the job's log", async () => {
    renderTab();
    await flushAsyncUpdates();

    const chevron = screen
      .getByTestId('actions-run-toggle-2')
      .querySelector('.lucide-chevron-right');
    expect(chevron).not.toHaveClass('rotate-90');
    fireEvent.click(screen.getByTestId('actions-run-toggle-2'));
    expect(chevron).toHaveClass('rotate-90');
    await flushAsyncUpdates();

    expect(api.githubActionJobs).toHaveBeenCalledWith('project-1', 2);
    // Only the jobs show at first, a failed one closed too.
    expect(screen.getByTestId('actions-job-toggle-70')).toBeInTheDocument();
    expect(screen.queryByTestId('actions-job-70-step-1')).toBeNull();
    fireEvent.click(screen.getByTestId('actions-job-toggle-70'));
    // The failed step is marked.
    expect(screen.getByTestId('actions-job-70-step-1').textContent).toContain('Set up job');
    const failedStep = screen.getByTestId('actions-job-70-step-2');
    expect(failedStep.textContent).toContain('Run tests');
    expect(failedStep.dataset.failed).toBe('true');
    expect(screen.getByTestId('actions-job-70-step-1').dataset.failed).toBeUndefined();

    fireEvent.click(screen.getByTestId('actions-job-log-toggle-70'));
    await flushAsyncUpdates();

    expect(api.githubActionJobLog).toHaveBeenCalledWith('project-1', 70);
    const log = screen.getByTestId('actions-job-log-70');
    expect(log.textContent).toContain('Error: exit 1');
    // ANSI colors are rendered, not shown as raw escapes.
    expect(log.innerHTML).not.toContain('\x1b');
  });

  test('a passing job keeps its steps closed until its line is clicked', async () => {
    api.githubActionJobs.mockReturnValue(
      okAsync({
        jobs: [
          {
            ...FAILED_JOB,
            conclusion: 'success',
            steps: FAILED_JOB.steps.map((step) => ({ ...step, conclusion: 'success' as const })),
          },
        ],
      }),
    );
    renderTab();
    await flushAsyncUpdates();

    fireEvent.click(screen.getByTestId('actions-run-toggle-2'));
    await flushAsyncUpdates();

    expect(screen.queryByTestId('actions-job-70-step-1')).toBeNull();
    expect(screen.queryByTestId('actions-job-log-toggle-70')).toBeNull();

    fireEvent.click(screen.getByTestId('actions-job-toggle-70'));
    await flushAsyncUpdates();

    expect(screen.getByTestId('actions-job-70-step-1').textContent).toContain('Set up job');
    expect(screen.getByTestId('actions-job-70-step-2').textContent).toContain('Run tests');
  });

  test("shows the PR's check summary and opens its checks failures first", async () => {
    seedPR('project-1', 51, { detail: DETAIL });
    renderTab({ prNumber: 51 });
    await flushAsyncUpdates();

    expect(screen.getByTestId('ci-summary-counts')).toBeTruthy();
    fireEvent.click(screen.getByTestId('actions-pr-checks-toggle'));

    const rows = screen.getAllByTestId(/^ci-check-\d+$/);
    expect(rows.map((r) => r.dataset.testid)).toEqual(['ci-check-3', 'ci-check-2', 'ci-check-1']);
  });
});

describe('ActionsTab PR checks', () => {
  test('the PR is the PR chip, with a link to GitHub when its URL is known', async () => {
    seedPR('project-1', 51, { detail: DETAIL });
    const { unmount } = renderTab({ prNumber: 51, prUrl: 'https://github.com/acme/repo/pull/51' });
    await flushAsyncUpdates();

    expect(screen.getByTestId('actions-pr-number')).toHaveTextContent('#51');
    const link = screen.getByTestId('actions-pr-number-external');
    expect(link).toHaveAttribute('href', 'https://github.com/acme/repo/pull/51');
    expect(link).toHaveAttribute('target', '_blank');
    // Following the link does not open the check list.
    expect(screen.getByTestId('actions-pr-checks-toggle')).not.toContainElement(link);
    unmount();

    renderTab({ prNumber: 51 });
    await flushAsyncUpdates();
    expect(screen.queryByTestId('actions-pr-number-external')).toBeNull();
    expect(screen.getByTestId('actions-pr-number')).toHaveTextContent('#51');
  });

  test('each check state draws its own labelled icon', async () => {
    const checks = [
      check(1, 'queued', null),
      check(2, 'in_progress', null),
      check(3, 'completed', 'success'),
      check(4, 'completed', 'failure'),
      check(5, 'completed', 'skipped'),
      check(6, 'completed', 'cancelled'),
      check(7, 'completed', 'timed_out'),
    ];
    seedPR('project-1', 51, { detail: buildPRDetail({ ...DETAIL, checks }) });
    renderTab({ prNumber: 51 });
    await flushAsyncUpdates();
    fireEvent.click(screen.getByTestId('actions-pr-checks-toggle'));

    const icon = (id: number) =>
      screen.getByTestId(`ci-check-${id}`).querySelector('[data-check-state]') as HTMLElement;
    const states = checks.map((c) => icon(c.id).dataset.checkState);
    expect(states).toEqual([
      'queued',
      'in_progress',
      'success',
      'failure',
      'skipped',
      'cancelled',
      'failure',
    ]);
    // A queued check is not drawn as running, and a skipped one is not a success.
    expect(icon(1).getAttribute('data-slot')).not.toBe('spinner');
    expect(icon(2).getAttribute('data-slot')).toBe('spinner');
    expect(icon(5).innerHTML).not.toBe(icon(3).innerHTML);
    const labels = checks.slice(0, 6).map((c) => icon(c.id).getAttribute('aria-label'));
    expect(labels).toEqual([
      'Queued',
      'In progress',
      'Succeeded',
      'Failed',
      'Skipped',
      'Cancelled',
    ]);
  });

  test('a running check shows when it started, a finished one its duration, a queued one nothing', async () => {
    const startedAt = new Date(Date.now() - 5 * 60_000).toISOString();
    const checks = [
      { ...check(1, 'in_progress', null), started_at: startedAt },
      {
        ...check(2, 'completed', 'success'),
        started_at: '2026-11-19T10:00:00Z',
        completed_at: '2026-11-19T10:03:04Z',
      },
      check(3, 'queued', null),
    ];
    seedPR('project-1', 51, { detail: buildPRDetail({ ...DETAIL, checks }) });
    renderTab({ prNumber: 51 });
    await flushAsyncUpdates();
    fireEvent.click(screen.getByTestId('actions-pr-checks-toggle'));

    expect(screen.getByTestId('ci-check-time-1')).toHaveTextContent(/^started /);
    expect(screen.getByTestId('ci-check-time-2')).toHaveTextContent('3m 4s');
    expect(screen.queryByTestId('ci-check-time-3')).toBeNull();
  });
});

describe('sortChecks', () => {
  test('orders failures, then pending, then successes', () => {
    expect(sortChecks(CHECKS).map((c) => c.id)).toEqual([3, 2, 1]);
  });
});

describe('github-actions helpers', () => {
  test('formats durations', () => {
    expect(formatActionDuration(5_000)).toBe('5s');
    expect(formatActionDuration(184_000)).toBe('3m 4s');
    expect(formatActionDuration(3_720_000)).toBe('1h 2m');
  });

  test('a finished run lasts until its last update; a running one until now', () => {
    expect(runDurationMs(run(1))).toBe(184_000);
    const now = Date.parse('2026-11-19T10:00:10Z');
    expect(runDurationMs(run(1, { status: 'in_progress', conclusion: null }), now)).toBe(10_000);
  });

  test("derives the repository's Actions page from a run", () => {
    expect(repoActionsUrl(RUNS)).toBe('https://github.com/acme/repo/actions');
    expect(repoActionsUrl([])).toBeNull();
  });

  test('re-runs only finished failed runs', () => {
    expect(canRerunFailed(run(1, { conclusion: 'failure' }))).toBe(true);
    expect(canRerunFailed(run(1, { conclusion: 'startup_failure' }))).toBe(true);
    expect(canRerunFailed(run(1, { conclusion: 'cancelled' }))).toBe(false);
    expect(canRerunFailed(run(1, { status: 'in_progress', conclusion: null }))).toBe(false);
  });
});
