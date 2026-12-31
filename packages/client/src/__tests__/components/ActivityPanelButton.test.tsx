import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import type { Job, Watcher } from '@funny/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';

import { ActivityPanelButton } from '@/components/sidebar/ActivityPanelButton';
import { TooltipProvider } from '@/components/ui/tooltip';
import { applyActivitiesRemoved } from '@/data/activities/apply-event';
import { buildActivity, seedActivities } from '@/data/activities/testing';
import { seedBackgroundActivity } from '@/data/background/testing';
import { useActivityPanelStore } from '@/stores/activity-panel-store';
import { useAuthStore } from '@/stores/auth-store';
import { useCloneRetryStore } from '@/stores/clone-retry-store';
import { useProjectStore } from '@/stores/project-store';
import { useRunnerStatusStore } from '@/stores/runner-status-store';
import { useThreadStore } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';

import { mockT } from '../helpers/mock-i18n';
import { renderWithProviders } from '../helpers/render';

const renderPanel = () =>
  renderWithProviders(
    <TooltipProvider>
      <ActivityPanelButton />
    </TooltipProvider>,
  );

const actions = (() => ({ cancelJob: vi.fn(), cancelWatcher: vi.fn() }))();
mock.module('@/data/background/actions', () => actions);

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: mockT,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

function makeJob(id: string, overrides: Partial<Job> = {}): Job {
  return {
    id,
    threadId: 'thread-1',
    userId: 'user-1',
    command: 'bun run import',
    cwd: '/repo',
    label: id,
    pid: id === 'active-job' ? 123 : null,
    logPath: `/tmp/${id}.log`,
    exitPath: `/tmp/${id}.exit`,
    status: 'exited',
    exitCode: 0,
    startedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:10:00.000Z',
    ...overrides,
  };
}

function makeWatcher(id: string, overrides: Partial<Watcher> = {}): Watcher {
  return {
    id,
    threadId: 'thread-1',
    userId: 'user-1',
    key: id,
    label: id,
    nextWakeAt: Date.parse('2026-01-01T00:30:00.000Z'),
    lastDelayMs: 60_000,
    wakeCount: 0,
    maxWakes: 20,
    deadline: null,
    status: 'done',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:10:00.000Z',
    ...overrides,
  };
}

function expectBefore(first: HTMLElement, second: HTMLElement) {
  expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
}

describe('ActivityPanelButton: jobs and watchers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ isAuthenticated: false, isLoading: false, user: null });
    useProjectStore.setState({ selectedProjectId: 'project-1' });
    useThreadStore.setState({ activeThread: null });
    seedBackgroundActivity({});
    useActivityPanelStore.setState({ open: false, tab: 'jobs' });
  });

  test('groups active jobs and pending watchers above history', async () => {
    const activeJob = makeJob('active-job', {
      status: 'running',
      startedAt: '2026-01-01T00:05:00.000Z',
      updatedAt: '2026-01-01T00:05:00.000Z',
    });
    const historicalJob = makeJob('historical-job', {
      startedAt: '2026-01-01T00:20:00.000Z',
      updatedAt: '2026-01-01T00:25:00.000Z',
    });
    const activeWatcher = makeWatcher('active-watcher', {
      status: 'pending',
      createdAt: '2026-01-01T00:01:00.000Z',
      updatedAt: '2026-01-01T00:01:00.000Z',
    });
    const historicalWatcher = makeWatcher('historical-watcher', {
      createdAt: '2026-01-01T00:30:00.000Z',
      updatedAt: '2026-01-01T00:35:00.000Z',
    });

    seedBackgroundActivity({
      jobs: [activeJob, historicalJob],
      watchers: [activeWatcher, historicalWatcher],
    });

    renderPanel();

    const trigger = screen.getByTestId('sidebar-activity');
    expect(trigger).toHaveAccessibleName('activity.title · activity.runningCount:2');
    fireEvent.click(trigger);

    expectBefore(
      await screen.findByTestId('job-row-active-job'),
      screen.getByTestId('job-row-historical-job'),
    );

    // Jobs and watchers have their own tabs; each keeps active above history.
    act(() => useActivityPanelStore.setState({ tab: 'watchers' }));
    expectBefore(
      await screen.findByTestId('watcher-row-active-watcher'),
      screen.getByTestId('watcher-row-historical-watcher'),
    );
  });
  test('a row shows its title and when it started, or how long ago it ended', async () => {
    seedBackgroundActivity({
      jobs: [
        makeJob('running-job', { status: 'running', startedAt: '2026-01-01T00:00:00.000Z' }),
        makeJob('done-job', { updatedAt: '2026-01-01T00:10:00.000Z' }),
      ],
      watchers: [
        makeWatcher('pending-watcher', { status: 'pending' }),
        makeWatcher('done-watcher'),
      ],
    });
    renderPanel();
    fireEvent.click(screen.getByTestId('sidebar-activity'));

    const running = await screen.findByTestId('job-row-running-job');
    expect(running).toHaveTextContent('running-job');
    expect(running).toHaveTextContent('activity.startedAgo');
    // Only the title and the time: no command line.
    expect(running).not.toHaveTextContent('bun run import');
    const done = screen.getByTestId('job-row-done-job');
    expect(done).toHaveTextContent(/^done-job\s*time\./);
    expect(done).not.toHaveTextContent('activity.startedAgo');

    act(() => useActivityPanelStore.setState({ tab: 'watchers' }));
    const pending = await screen.findByTestId('watcher-row-pending-watcher');
    expect(pending).toHaveTextContent('activity.startedAgo');
    expect(pending).not.toHaveTextContent('checked');
    expect(screen.getByTestId('watcher-row-done-watcher')).not.toHaveTextContent(
      'activity.startedAgo',
    );
  });

  test('job and watcher rows show a status icon, as activity rows do', async () => {
    seedBackgroundActivity({
      jobs: [
        makeJob('ok-job'),
        makeJob('bad-job', { exitCode: 1 }),
        makeJob('live-job', { status: 'running' }),
        makeJob('stopped-job', { status: 'cancelled' }),
      ],
      watchers: [
        makeWatcher('waiting-watcher', { status: 'pending' }),
        makeWatcher('done-watcher'),
        makeWatcher('late-watcher', { status: 'expired' }),
      ],
    });
    renderPanel();
    fireEvent.click(screen.getByTestId('sidebar-activity'));

    const icon = (testId: string) => screen.getByTestId(testId).querySelector('[role="img"]');
    await screen.findByTestId('job-row-ok-job');
    expect(icon('job-row-ok-job')).toHaveClass('lucide-check');
    expect(icon('job-row-bad-job')).toHaveClass('lucide-circle-alert');
    expect(icon('job-row-live-job')?.querySelector('.animate-spin')).not.toBeNull();
    expect(icon('job-row-stopped-job')).toHaveClass('lucide-circle-slash');

    act(() => useActivityPanelStore.setState({ tab: 'watchers' }));
    await screen.findByTestId('watcher-row-waiting-watcher');
    expect(icon('watcher-row-waiting-watcher')).toHaveClass(
      'lucide-alarm-clock',
      'text-status-warning',
    );
    expect(icon('watcher-row-done-watcher')).toHaveClass('lucide-check');
    expect(icon('watcher-row-late-watcher')).toHaveClass('lucide-circle-alert');
  });

  test('draws the first page only and loads the rest as it scrolls, with no counter or headers', async () => {
    const jobs = Array.from({ length: 35 }, (_, i) =>
      makeJob(`job-${i}`, { status: i === 34 ? 'running' : 'exited' }),
    );
    seedBackgroundActivity({ jobs });
    renderPanel();
    fireEvent.click(screen.getByTestId('sidebar-activity'));
    const panel = await screen.findByTestId('watcher-panel');
    expect(within(panel).getAllByTestId(/^job-row-/)).toHaveLength(30);
    // The running job comes first.
    expect(within(panel).getByTestId('job-row-job-34')).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Stop process' })).toBeInTheDocument();
    expect(within(panel).getByTestId('jobs-panel-load-more')).toBeInTheDocument();
    expect(within(panel).queryByText('History')).toBeNull();
    expect(within(panel).queryByText(/in history/)).toBeNull();
    expect(within(panel).queryByRole('button', { name: /View (more|all)/ })).toBeNull();
  });

  test('requires confirmation before stopping a process', async () => {
    seedBackgroundActivity({ jobs: [makeJob('running', { status: 'running' })] });
    renderPanel();
    fireEvent.click(screen.getByTestId('sidebar-activity'));
    fireEvent.click(await screen.findByRole('button', { name: 'Stop process' }));
    expect(actions.cancelJob).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^Stop$/ }));
    expect(actions.cancelJob).toHaveBeenCalledWith('running');
  });
});

const activityActions = (() => ({
  dismissActivity: vi.fn(),
  clearFinishedActivities: vi.fn(),
}))();
mock.module('@/data/activities/actions', () => activityActions);

const navigate = (() => vi.fn())();
// bun has no importOriginal: copy the real module before mocking it.
const actualRouter = { ...(await import('react-router-dom')) };
mock.module('react-router-dom', () => ({
  ...actualRouter,
  useNavigate: () => navigate,
}));

describe('ActivityPanelButton: activity tab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedBackgroundActivity({});
    seedActivities([]);
    useRunnerStatusStore.setState({ status: 'online' });
    useActivityPanelStore.setState({ open: false, tab: 'activity' });
    useCloneRetryStore.setState({ pending: null });
    useUIStore.setState({ addProjectOpen: false });
  });

  const openPanel = async () => {
    fireEvent.click(screen.getByTestId('sidebar-activity'));
    return screen.findByTestId('activity-panel');
  };

  test('lists running first, then finished newest first, with the error text', async () => {
    seedActivities([
      buildActivity({ id: 'old', status: 'succeeded', endedAt: '2026-11-20T10:01:00.000Z' }),
      buildActivity({
        id: 'new',
        status: 'failed',
        error: 'destination exists',
        endedAt: '2026-11-20T10:05:00.000Z',
      }),
      buildActivity({ id: 'run', status: 'running', step: 'Cloning' }),
    ]);
    renderPanel();
    const panel = await openPanel();
    const rows = within(panel).getAllByTestId(/^activity-item-(old|new|run)$/);
    expect(rows.map((r) => r.dataset.testid)).toEqual([
      'activity-item-run',
      'activity-item-new',
      'activity-item-old',
    ]);
    expect(screen.getByTestId('activity-item-detail-new')).toHaveTextContent('destination exists');
    expect(screen.getByTestId('activity-item-detail-run')).toHaveTextContent('Cloning');
    // Text scales with the font-size setting: no pixel sizes on the rows.
    expect(rows[0].innerHTML).not.toMatch(/text-\[\d+px\]/);
  });

  test('shows "runner offline" on a running row whose runner is gone, and lets it be dismissed', async () => {
    useRunnerStatusStore.setState({ status: 'offline' });
    seedActivities([buildActivity({ id: 'run', status: 'running' })]);
    renderPanel();
    await openPanel();
    expect(screen.getByTestId('activity-item-detail-run')).toHaveTextContent(
      'activity.runnerOffline',
    );
    fireEvent.click(screen.getByTestId('activity-item-dismiss-run'));
    expect(activityActions.dismissActivity).toHaveBeenCalledWith('run');
  });

  test('hides dismiss on a running row whose runner is connected; clear finished is offered', async () => {
    seedActivities([
      buildActivity({ id: 'run', status: 'running' }),
      buildActivity({ id: 'done', status: 'succeeded' }),
    ]);
    renderPanel();
    await openPanel();
    expect(screen.queryByTestId('activity-item-dismiss-run')).toBeNull();
    expect(screen.getByTestId('activity-item-dismiss-done')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('activity-panel-clear-finished'));
    expect(activityActions.clearFinishedActivities).toHaveBeenCalled();
  });

  test('a dot, not numbers: red with a failure, blue with only running work, counted in the name', async () => {
    seedActivities([
      buildActivity({ id: 'a', status: 'running' }),
      buildActivity({ id: 'b', status: 'running' }),
      buildActivity({ id: 'c', status: 'failed' }),
    ]);
    renderPanel();
    const trigger = screen.getByTestId('sidebar-activity');
    const dot = await screen.findByTestId('sidebar-activity-dot');
    expect(dot).toHaveAttribute('data-tone', 'failed');
    expect(trigger).toHaveTextContent(/^$/);
    expect(trigger).toHaveAccessibleName(
      'activity.title · activity.runningCount:2 · activity.failedCount:1',
    );

    act(() => applyActivitiesRemoved({ ids: ['c'] }));
    await waitFor(() =>
      expect(screen.getByTestId('sidebar-activity-dot')).toHaveAttribute('data-tone', 'running'),
    );
    act(() => applyActivitiesRemoved({ ids: ['a', 'b'] }));
    await waitFor(() => expect(screen.queryByTestId('sidebar-activity-dot')).toBeNull());
  });

  test('retrying a failed clone opens the clone form with its values and starts nothing', async () => {
    seedActivities([
      buildActivity({
        id: 'c1',
        status: 'failed',
        input: {
          cloneUrl: 'https://github.com/acme/widget.git',
          destinationPath: '/code',
          name: 'widget',
        },
      }),
    ]);
    renderPanel();
    await openPanel();
    fireEvent.click(screen.getByTestId('activity-item-retry-c1'));
    expect(useCloneRetryStore.getState().pending).toEqual({
      cloneUrl: 'https://github.com/acme/widget.git',
      destinationPath: '/code',
      name: 'widget',
    });
    expect(useUIStore.getState().addProjectOpen).toBe(true);
    expect(activityActions.dismissActivity).not.toHaveBeenCalled();
  });

  test('clicking a change that waits for approval opens its automation to review it', async () => {
    seedActivities([
      buildActivity({
        id: 'd1',
        kind: 'automation.definition_changed',
        status: 'failed',
        projectId: 'p1',
        input: { automationId: 'auto1', path: '.funny/automations/x.yaml', fields: ['check'] },
      }),
    ]);
    renderPanel();
    await openPanel();
    expect(screen.queryByTestId('activity-item-retry-d1')).toBeNull();
    fireEvent.click(screen.getByTestId('activity-item-open-d1'));
    expect(useUIStore.getState()).toMatchObject({
      settingsOpen: true,
      activeSettingsPage: 'automations',
      settingsAutomation: { id: 'auto1', review: true },
    });
    expect(useActivityPanelStore.getState().open).toBe(false);
    useUIStore.getState().closeSettings();
    expect(useUIStore.getState().settingsAutomation).toBeNull();
  });
});
