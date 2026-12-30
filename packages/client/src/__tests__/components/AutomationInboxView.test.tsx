import { afterEach, beforeEach, describe, expect, spyOn, test, mock } from 'bun:test';

import type {
  Automation,
  AutomationIssueFactoryRun,
  AutomationRunIssue,
  InboxItem,
  InboxThread,
} from '@funny/shared';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { errAsync, okAsync } from 'neverthrow';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

import { seedAutomations } from '@/data/automations/testing';
import { buildProject, seedProjects } from '@/data/projects/testing';
import { buildThread, seedThreadIndex } from '@/data/threads/testing';
import { LeftViewScope } from '@/hooks/use-left-view';
import { api } from '@/lib/api';
import { gitApi } from '@/lib/api/git';
import { githubApi } from '@/lib/api/github';
import { projectsApi } from '@/lib/api/projects';
import { threadsApi } from '@/lib/api/threads';
import { setActiveOrgSlug } from '@/lib/url-state';
import { useGitHubItemViewerStore } from '@/stores/github-item-viewer-store';
import { useInboxSortStore } from '@/stores/inbox-sort-store';
import { useProjectStore } from '@/stores/project-store';
import { useThreadReadStore } from '@/stores/thread-read-store';
import { useUIStore } from '@/stores/ui-store';

import { flushAsyncUpdates } from '../helpers/render';

// happy-dom has no scrollIntoView; cmdk scrolls the highlighted row into view.
Element.prototype.scrollIntoView ??= () => {};

const actualLoaders = { ...(await import('@/data/automations/loaders')) };
mock.module('@/data/automations/loaders', () => ({
  ...actualLoaders,
  loadInbox: () => okAsync(null),
  loadAutomations: () => okAsync([]),
  loadAllAutomations: () => okAsync([]),
}));

// The model picker asks the runner for its dynamic catalogs; none here.
const actualRunnerHooks = { ...(await import('@/data/runner/hooks')) };
mock.module('@/data/runner/hooks', () => ({ ...actualRunnerHooks, useAcpModels: () => ({}) }));

const triageCalls: Array<[string, string]> = [];
const { automationsApi } = await import('@/lib/api/automations');
automationsApi.triageRun = (runId, status) => {
  triageCalls.push([runId, status]);
  return okAsync({ ok: true as const });
};

const { AutomationInboxView } = await import('@/components/AutomationInboxView');
const { InboxRunPage } = await import('@/components/automation-inbox/InboxRunPage');

// Opening a run's thread beside the inbox loads that thread; keep it off the network.
const notReachable = () =>
  errAsync({ type: 'INTERNAL', message: 'not reachable in tests' } as never);
const spies: Array<{ mockRestore: () => void }> = [];

beforeEach(() => {
  spies.push(
    spyOn(threadsApi, 'listThreads').mockImplementation(notReachable),
    spyOn(api, 'getThread').mockImplementation(notReachable),
    spyOn(api, 'getThreadEvents').mockImplementation(notReachable),
    spyOn(api, 'listThreads').mockImplementation(notReachable),
    spyOn(threadsApi, 'getThread').mockImplementation(notReachable),
    spyOn(threadsApi, 'getThreadEvents').mockImplementation(notReachable),
    spyOn(githubApi, 'githubItem').mockImplementation(notReachable),
    spyOn(gitApi, 'getGitStatuses').mockImplementation(notReachable),
    spyOn(projectsApi, 'listBranches').mockImplementation(notReachable),
  );
});

afterEach(async () => {
  // Let the work the last render queued land inside act before the test ends.
  await flushAsyncUpdates();
  for (const spy of spies.splice(0)) spy.mockRestore();
});

const automation: Automation = {
  id: 'auto-1',
  projectId: 'proj-1',
  userId: 'user-1',
  name: 'Daily Issue Triage',
  prompt: 'Review all open issues',
  schedule: '0 9 * * *',
  provider: 'claude',
  model: 'sonnet',
  mode: 'local',
  permissionMode: 'autoEdit',
  maxRunHistory: 10,
  runsIn: 'worktree',
  enabled: true,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

function renderAt(path: string, scope: 'inbox' | null = null) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="*"
          element={
            <>
              <LeftViewScope value={scope}>
                <AutomationInboxView />
              </LeftViewScope>
              <LocationProbe />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

describe('AutomationInboxView — Manage Automations', () => {
  beforeEach(() => {
    // buildPath() prefixes the active org slug, which other suites leave set.
    setActiveOrgSlug(null);
    seedProjects([
      buildProject({ id: 'proj-1', name: 'funny' }),
      buildProject({ id: 'proj-2', name: 'aries' }),
      buildProject({ id: 'proj-3', name: 'empty' }),
    ]);
    seedAutomations({
      automations: [
        automation,
        { ...automation, id: 'auto-2', projectId: 'proj-2', name: 'Weekly Report' },
      ],
    });
    useProjectStore.setState({ selectedProjectId: 'proj-1' });
  });

  test('shows the automations in a popup, with no navigation', async () => {
    render(
      <MemoryRouter initialEntries={['/inbox']}>
        <Routes>
          <Route
            path="*"
            element={
              <>
                <AutomationInboxView />
                <LocationProbe />
              </>
            }
          />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.queryByText('Daily Issue Triage')).toBeNull();
    fireEvent.click(screen.getByTestId('inbox-manage-automations'));
    await flushAsyncUpdates();

    expect(screen.getByTestId('location').textContent).toBe('/inbox');
    expect(screen.getByTestId('automations-dialog')).toBeInTheDocument();
    // Opens on "All projects": every project's automations, grouped by project.
    expect(screen.getByText('Daily Issue Triage')).toBeInTheDocument();
    expect(screen.getByText('Weekly Report')).toBeInTheDocument();
    expect(screen.getByTestId('automations-group-proj-1')).toBeInTheDocument();
    expect(screen.getByTestId('automations-group-proj-2')).toBeInTheDocument();
    expect(screen.queryByTestId('automations-group-proj-3')).toBeNull();

    // The search narrows them by name or prompt.
    fireEvent.change(screen.getByTestId('automations-search-input'), {
      target: { value: 'weekly' },
    });
    expect(screen.queryByText('Daily Issue Triage')).toBeNull();
    expect(screen.getByText('Weekly Report')).toBeInTheDocument();

    fireEvent.keyDown(screen.getByTestId('automations-dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('automations-dialog')).toBeNull());
  });

  test('opens the popup straight from its URL, on the project in its path, and closing it goes to the inbox', async () => {
    renderAt('/projects/proj-2/inbox/automations');
    await flushAsyncUpdates();

    expect(screen.getByTestId('automations-project')).toHaveTextContent('aries');
    expect(screen.getByText('Weekly Report')).toBeInTheDocument();
    expect(screen.queryByText('Daily Issue Triage')).toBeNull();

    fireEvent.keyDown(screen.getByTestId('automations-dialog'), { key: 'Escape' });
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).not.toContain('/automations'),
    );
  });

  test('an unknown ?project= shows every project', async () => {
    renderAt('/inbox/automations?project=gone');
    await flushAsyncUpdates();

    expect(screen.getByText('Daily Issue Triage')).toBeInTheDocument();
    expect(screen.getByText('Weekly Report')).toBeInTheDocument();
  });

  test('editing an automation shows its project, so it can be moved', async () => {
    render(
      <MemoryRouter initialEntries={['/inbox']}>
        <AutomationInboxView />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByTestId('inbox-manage-automations'));
    await flushAsyncUpdates();
    fireEvent.click(screen.getByTestId('automation-menu-auto-2'));
    fireEvent.click(await screen.findByTestId('automation-edit-auto-2'));
    await flushAsyncUpdates();

    expect(screen.getByTestId('automation-form-project')).toHaveTextContent('aries');
  });
});

function inboxItem(id: string, triageStatus: InboxItem['run']['triageStatus']): InboxItem {
  return {
    run: {
      id,
      automationId: 'auto-1',
      threadId: `thread-${id}`,
      status: 'completed',
      triageStatus,
      hasFindings: true,
      summary: `Summary of ${id}`,
      startedAt: '2026-11-26T10:00:00.000Z',
      completedAt: '2026-11-26T10:05:00.000Z',
    },
    automation,
    thread: { id: `thread-${id}`, projectId: 'proj-1', title: `Thread ${id}`, status: 'completed' },
  };
}

describe('AutomationInboxView — run list', () => {
  beforeEach(() => {
    setActiveOrgSlug(null);
    triageCalls.length = 0;
    seedProjects([buildProject({ id: 'proj-1', name: 'funny' })]);
    seedAutomations({
      automations: [automation],
      inbox: [
        inboxItem('run-1', 'pending'),
        inboxItem('run-2', 'pending'),
        inboxItem('run-3', 'pending'),
        inboxItem('run-4', 'dismissed'),
      ],
    });
  });

  test('lists the pending runs by default', () => {
    renderAt('/inbox');

    expect(screen.getByTestId('inbox-row-run-1')).toBeInTheDocument();
    expect(screen.getByTestId('inbox-row-run-3')).toBeInTheDocument();
    expect(screen.queryByTestId('inbox-row-run-4')).toBeNull();
  });

  test('a row reads like a thread row: its age alone, with the exact time in its tooltip', async () => {
    renderAt('/inbox');

    expect(screen.queryByText('Summary of run-1')).toBeNull();
    const exact = new Date('2026-11-26T10:05:00.000Z').toLocaleString('en', {
      hour: '2-digit',
      minute: '2-digit',
    });
    expect(screen.getByTestId('inbox-row-rest-run-1').textContent).not.toContain(exact);

    const row = screen.getByTestId('inbox-row-open-run-1');
    fireEvent.mouseEnter(row);
    fireEvent.mouseMove(row);
    expect(await screen.findByText((text) => text.includes(exact))).toBeInTheDocument();
  });

  test('a dot takes the place of the time, as in a thread row: failed, running or unread', () => {
    const withStatus = (id: string, status: 'failed' | 'running' | 'completed'): InboxItem => {
      const item = inboxItem(id, 'pending');
      return {
        ...item,
        run: { ...item.run, status },
        // The run ends after its thread: reading the thread is reading the run.
        thread: { ...item.thread!, completedAt: '2026-11-26T10:04:59.000Z' },
      };
    };
    seedAutomations({
      automations: [automation],
      inbox: [
        withStatus('run-failed', 'failed'),
        withStatus('run-running', 'running'),
        withStatus('run-new', 'completed'),
        withStatus('run-read', 'completed'),
      ],
    });
    const { readAt } = useThreadReadStore.getState();
    useThreadReadStore.setState({
      readAt: {
        'thread-run-failed': '2026-11-27T00:00:00.000Z',
        'thread-run-new': '2026-11-25T00:00:00.000Z',
        'thread-run-read': '2026-11-26T10:04:59.000Z',
      },
    });
    try {
      // The list, without opening the latest run (which would mark it read).
      renderAt('/projects/proj-1/threads/thread-run-read?left=inbox');
      const rest = (id: string) => screen.getByTestId(`inbox-row-rest-${id}`);
      const dot = (id: string) =>
        rest(id).querySelector<HTMLElement>('[data-state]')?.dataset.state;

      expect(dot('run-failed')).toBe('failed');
      expect(dot('run-running')).toBe('running');
      expect(dot('run-new')).toBe('unread');
      expect(dot('run-read')).toBeUndefined();
      expect(screen.getByTestId('inbox-row-open-run-failed')).toHaveAccessibleDescription(
        /^Failed · /,
      );
      expect(rest('run-read').textContent).not.toContain('·');
    } finally {
      useThreadReadStore.setState({ readAt });
    }
  });

  test('a run whose thread waits for the user shows as waiting, not as working', () => {
    const running = (id: string, status: InboxThread['status']): InboxItem => {
      const item = inboxItem(id, 'pending');
      return {
        ...item,
        run: { ...item.run, status: 'running', completedAt: undefined },
        thread: { ...item.thread!, status },
      };
    };
    seedAutomations({
      automations: [automation],
      inbox: [
        running('run-read', 'waiting'),
        running('run-blocked', 'running'),
        running('run-approved', 'waiting'),
      ],
    });
    // The live row is newer than the thread's copy in the inbox.
    seedThreadIndex({
      threadsById: {
        'thread-run-blocked': buildThread({ id: 'thread-run-blocked', status: 'waiting' }),
        'thread-run-approved': buildThread({ id: 'thread-run-approved', status: 'running' }),
      },
    });
    // The list, without opening the latest run.
    renderAt('/projects/proj-1/threads/thread-other?left=inbox');
    const dot = (id: string) =>
      screen.getByTestId(`inbox-row-rest-${id}`).querySelector<HTMLElement>('[data-state]')?.dataset
        .state;

    expect(dot('run-read')).toBe('waiting');
    expect(dot('run-blocked')).toBe('waiting');
    expect(dot('run-approved')).toBe('running');
    expect(screen.getByTestId('inbox-row-open-run-blocked')).toHaveAccessibleDescription(
      /^Waiting/,
    );
  });

  test('a failed run is tagged, and one that opened issues says where they are', () => {
    const issue = (
      number: number,
      state?: AutomationIssueFactoryRun['state'],
      delivery = false,
    ): AutomationRunIssue => ({
      number,
      url: '',
      findings: 1,
      findingIds: [],
      factory: state ? { state, reason: null, delivery } : null,
    });
    const withRun = (id: string, run: Partial<InboxItem['run']>): InboxItem => {
      const item = inboxItem(id, 'pending');
      return { ...item, run: { ...item.run, ...run } };
    };
    seedAutomations({
      automations: [automation],
      inbox: [
        withRun('failed', { status: 'failed' }),
        withRun('mixed', {
          issues: [
            issue(1),
            issue(2, 'merged'),
            issue(3, 'working'),
            issue(4, 'waiting_human'),
            issue(5, 'waiting_human', true),
            issue(6, 'working'),
          ],
        }),
        withRun('unknown', { issues: [{ ...issue(1), factory: undefined }] }),
        withRun('plain', {}),
      ],
    });
    renderAt('/projects/proj-1/threads/thread-other?left=inbox');
    const groups = (id: string) =>
      screen.queryAllByTestId(`inbox-row-issues-${id}`).map((e) => e.textContent);

    expect(screen.getByTestId('inbox-row-tags-failed').textContent).toBe('Error');
    expect(groups('mixed')).toEqual([
      '#4Needs a person',
      '#5Delivery',
      '#3#6Implementing',
      '#1Not in factory',
      '#2Merged',
    ]);
    // A server from before the field says nothing of the factory: neither does the row.
    expect(groups('unknown')).toEqual(['#1']);
    expect(screen.queryByTestId('inbox-row-tags-plain')).toBeNull();
  });

  test('an issue shows whether it is open, asking GitHub only when its run did not merge', async () => {
    const asked = spyOn(githubApi, 'githubItem').mockImplementation((_project, number) =>
      okAsync({ kind: 'issue', state: number === 1 ? 'open' : 'closed', url: '' } as never),
    );
    spies.push(asked);
    const issue = (number: number, state?: 'merged'): AutomationRunIssue => ({
      number,
      url: '',
      findings: 1,
      findingIds: [],
      factory: state ? { state, reason: null, delivery: false } : null,
    });
    const item = inboxItem('run-1', 'pending');
    seedAutomations({
      automations: [automation],
      inbox: [{ ...item, run: { ...item.run, issues: [issue(1), issue(2), issue(3, 'merged')] } }],
    });
    renderAt('/projects/proj-1/threads/thread-other?left=inbox');

    expect(await screen.findByTestId('inbox-row-issue-1-icon-open')).toBeInTheDocument();
    expect(await screen.findByTestId('inbox-row-issue-2-icon-closed')).toBeInTheDocument();
    expect(screen.getByTestId('inbox-row-issue-3-icon-closed')).toBeInTheDocument();
    expect(asked.mock.calls.map(([, number]) => number)).toEqual([1, 2]);
  });

  test('an issue of the row opens the issue, not the run', () => {
    const item = inboxItem('run-1', 'pending');
    seedAutomations({
      automations: [automation],
      inbox: [
        {
          ...item,
          run: { ...item.run, issues: [{ number: 7, url: '', findings: 1, findingIds: [] }] },
        },
      ],
    });
    renderAt('/projects/proj-1/threads/thread-other?left=inbox');
    const before = screen.getByTestId('location').textContent;
    try {
      fireEvent.click(screen.getByTestId('inbox-row-issue-7'));
      expect(useGitHubItemViewerStore.getState().target).toMatchObject({
        kind: 'issue',
        projectId: 'proj-1',
        number: 7,
      });
      expect(screen.getByTestId('location').textContent).toBe(before);
    } finally {
      useGitHubItemViewerStore.getState().close();
    }
  });

  test('a run that failed before its agent does not show its reason, and opens its own page', () => {
    const { run } = inboxItem('run-5', 'pending');
    seedAutomations({
      automations: [automation],
      inbox: [
        {
          automation,
          run: {
            ...run,
            status: 'failed',
            threadId: undefined,
            summary: 'The check exited with 2',
          },
        },
      ],
    });
    renderAt('/inbox?projects=proj-1');

    const row = screen.getByTestId('inbox-row-run-5');
    expect(row).not.toHaveTextContent('The check exited with 2');

    fireEvent.click(screen.getByTestId('inbox-row-open-run-5'));
    const search = new URLSearchParams(
      screen.getByTestId('location').textContent?.replace('/inbox', ''),
    );
    expect(Object.fromEntries(search)).toEqual({ projects: 'proj-1', run: 'run-5' });
    expect(row).toHaveAttribute('aria-current', 'true');

    render(
      <MemoryRouter initialEntries={['/inbox?run=run-5']}>
        <InboxRunPage runId="run-5" />
      </MemoryRouter>,
    );
    // A run from before its cause was stored can be run again too.
    expect(screen.getByTestId('run-recovery-run-again')).toBeInTheDocument();
    expect(screen.getByTestId('inbox-run-outcome-run-5')).toHaveTextContent(
      'The check exited with 2',
    );
  });

  test('a failed run is run again from its row: it is reviewed, and the new run opens', async () => {
    const item = inboxItem('run-6', 'pending');
    seedAutomations({
      automations: [automation],
      inbox: [{ ...item, run: { ...item.run, status: 'failed' } }, inboxItem('run-7', 'pending')],
    });
    const again = spyOn(automationsApi, 'runAgain').mockImplementation(() =>
      okAsync({ runId: 'run-8', threadId: 'thread-run-8', inProgress: false }),
    );
    try {
      renderAt('/inbox');
      expect(screen.queryByTestId('inbox-row-again-run-7')).toBeNull();
      fireEvent.click(screen.getByTestId('inbox-row-again-run-6'));
      await waitFor(() =>
        expect(screen.getByTestId('location').textContent).toBe(
          '/projects/proj-1/threads/thread-run-8?left=inbox',
        ),
      );
      expect(again.mock.calls).toEqual([['run-6']]);
      expect(screen.queryByTestId('inbox-row-run-6')).toBeNull();
    } finally {
      again.mockRestore();
    }
  });

  test('changes the status of every selected run at once', async () => {
    renderAt('/inbox');

    fireEvent.click(screen.getByTestId('inbox-row-check-run-1'));
    fireEvent.click(screen.getByTestId('inbox-row-check-run-2'));
    expect(screen.getByTestId('inbox-selected-count')).toHaveTextContent('2 selected');

    fireEvent.click(screen.getByTestId('inbox-bulk-review'));

    expect(triageCalls).toEqual([
      ['run-1', 'reviewed'],
      ['run-2', 'reviewed'],
    ]);
    // Reviewed runs leave the "pending" list; the third stays.
    await waitFor(() => expect(screen.queryByTestId('inbox-row-run-1')).toBeNull());
    expect(screen.queryByTestId('inbox-row-run-2')).toBeNull();
    expect(screen.getByTestId('inbox-row-run-3')).toBeInTheDocument();
  });

  test('opening a run navigates to its thread without closing the inbox first', () => {
    useUIStore.setState({ automationInboxOpen: true });
    renderAt('/inbox');

    fireEvent.click(screen.getByTestId('inbox-row-open-run-1'));

    expect(screen.getByTestId('location').textContent).toBe(
      '/projects/proj-1/threads/thread-run-1',
    );
    // The route sync closes it with the URL change; closing it here showed the
    // new-thread input while the URL was still /inbox.
    expect(useUIStore.getState().automationInboxOpen).toBe(true);
  });

  test('a run opened from the inbox as a left view keeps the inbox beside the thread', () => {
    renderAt('/inbox', 'inbox');
    fireEvent.click(screen.getByTestId('inbox-row-open-run-2'));
    expect(screen.getByTestId('location').textContent).toBe(
      '/projects/proj-1/threads/thread-run-2?left=inbox',
    );
  });

  describe('opens the most recent run', () => {
    const at = (item: InboxItem, completedAt: string): InboxItem => ({
      ...item,
      run: { ...item.run, completedAt },
    });
    const location = () => screen.getByTestId('location').textContent;

    test('of the listed ones, skipping a run with no thread', async () => {
      const noThread = at(inboxItem('run-new', 'pending'), '2026-11-29T10:00:00.000Z');
      seedAutomations({
        automations: [automation],
        inbox: [
          at(inboxItem('run-old', 'pending'), '2026-11-26T10:00:00.000Z'),
          { ...noThread, thread: undefined },
          at(inboxItem('run-reviewed', 'reviewed'), '2026-11-28T10:00:00.000Z'),
          at(inboxItem('run-latest', 'pending'), '2026-11-27T10:00:00.000Z'),
        ],
      });
      renderAt('/inbox', 'inbox');
      await flushAsyncUpdates();
      expect(location()).toBe('/projects/proj-1/threads/thread-run-latest?left=inbox');
    });

    test('but leaves the thread that is already open', async () => {
      renderAt('/projects/proj-1/threads/thread-run-3?left=inbox', 'inbox');
      await flushAsyncUpdates();
      expect(location()).toBe('/projects/proj-1/threads/thread-run-3?left=inbox');
    });

    test('and not over the list of automations', async () => {
      renderAt('/inbox/automations', 'inbox');
      await flushAsyncUpdates();
      expect(location()).toBe('/inbox/automations');
    });

    test('and nothing when no run is listed', async () => {
      seedAutomations({ automations: [automation], inbox: [inboxItem('run-9', 'reviewed')] });
      renderAt('/inbox', 'inbox');
      await flushAsyncUpdates();
      expect(location()).toBe('/inbox');
    });
  });

  test('highlights the run whose thread is open beside the inbox', () => {
    renderAt('/projects/proj-1/threads/thread-run-1');
    expect(screen.getByTestId('inbox-row-run-1')).toHaveAttribute('aria-current', 'true');
  });

  test('the header has no title, count or filter, only the search, the sort and the automations', () => {
    renderAt('/inbox');

    const header = screen.getByTestId('inbox-header');
    expect(header.textContent).toBe('');
    for (const id of ['inbox-search-open', 'inbox-sort', 'inbox-manage-automations']) {
      expect(header).toContainElement(screen.getByTestId(id));
    }
    expect(screen.queryByTestId('inbox-search')).toBeNull();

    // Select all is on the line below, where the bulk actions show once runs are selected.
    const line = screen.getByTestId('inbox-selection-line');
    expect(line).toContainElement(screen.getByTestId('inbox-select-all'));
    expect(screen.queryByTestId('inbox-bulk-review')).toBeNull();
    fireEvent.click(screen.getByTestId('inbox-row-check-run-1'));
    expect(line).toContainElement(screen.getByTestId('inbox-bulk-review'));
    expect(screen.getByTestId('inbox-search-open')).toBeInTheDocument();
  });

  test('sorts the runs, and still opens the most recent one', async () => {
    const at = (id: string, day: string): InboxItem => {
      const item = inboxItem(id, 'pending');
      return { ...item, run: { ...item.run, completedAt: `2026-11-${day}T10:00:00.000Z` } };
    };
    seedAutomations({
      automations: [automation],
      inbox: [at('run-old', '26'), at('run-new', '27')],
    });
    const order = () =>
      screen.getAllByTestId(/^inbox-row-run-(old|new)$/).map((row) => row.dataset.testid);

    act(() => useInboxSortStore.getState().setSort('newest'));
    renderAt('/inbox', 'inbox');
    expect(order()).toEqual(['inbox-row-run-new', 'inbox-row-run-old']);
    act(() => useInboxSortStore.getState().setSort('oldest'));
    expect(order()).toEqual(['inbox-row-run-old', 'inbox-row-run-new']);
    await flushAsyncUpdates();
    expect(screen.getByTestId('location').textContent).toBe(
      '/projects/proj-1/threads/thread-run-new?left=inbox',
    );
    act(() => useInboxSortStore.getState().setSort('newest'));
  });

  describe('search', () => {
    const rows = () =>
      screen.queryAllByTestId(/^inbox-row-run-\d$/).map((row) => row.dataset.testid?.slice(-1));
    const openSearch = async () => {
      fireEvent.click(screen.getByTestId('inbox-search-open'));
      await flushAsyncUpdates();
    };

    test('its popup holds the field, which filters the list through the runs of any status', async () => {
      renderAt('/inbox');
      expect(screen.queryByTestId('inbox-search-input')).toBeNull();
      await openSearch();
      expect(screen.getByTestId('inbox-search')).toContainElement(
        screen.getByTestId('inbox-search-input'),
      );
      // Nothing typed yet: still the runs pending review.
      expect(rows().toSorted()).toEqual(['1', '2', '3']);

      // Run 4 was dismissed, so only a search finds it.
      fireEvent.change(screen.getByTestId('inbox-search-input'), {
        target: { value: 'thread run-4' },
      });
      expect(rows()).toEqual(['4']);
    });

    test('closing the popup keeps the search, marked on its button, until it is cleared', async () => {
      renderAt('/inbox');
      const button = screen.getByTestId('inbox-search-open');
      expect(button).toHaveAttribute('aria-pressed', 'false');
      await openSearch();
      fireEvent.click(screen.getByTestId('inbox-status-dismissed'));
      fireEvent.keyDown(screen.getByTestId('inbox-search'), { key: 'Escape' });
      await waitFor(() => expect(screen.queryByTestId('inbox-search')).toBeNull());
      expect(rows()).toEqual(['4']);
      expect(button).toHaveAttribute('aria-pressed', 'true');

      await openSearch();
      fireEvent.click(screen.getByTestId('inbox-clear-filters'));
      expect(rows().toSorted()).toEqual(['1', '2', '3']);
      expect(button).toHaveAttribute('aria-pressed', 'false');
    });
  });

  test('select all takes every listed run, shift-click a range', () => {
    renderAt('/inbox');

    fireEvent.click(screen.getByTestId('inbox-select-all'));
    expect(screen.getByTestId('inbox-selected-count')).toHaveTextContent('3 selected');
    fireEvent.click(screen.getByTestId('inbox-select-all'));
    expect(screen.queryByTestId('inbox-selected-count')).toBeNull();

    fireEvent.click(screen.getByTestId('inbox-row-check-run-1'));
    fireEvent.click(screen.getByTestId('inbox-row-check-run-3'), { shiftKey: true });
    expect(screen.getByTestId('inbox-selected-count')).toHaveTextContent('3 selected');
  });

  test('lists the runs of every project in the scope, which only the app toolbar changes', async () => {
    seedProjects([
      buildProject({ id: 'proj-1', name: 'funny' }),
      buildProject({ id: 'proj-2', name: 'aries' }),
      buildProject({ id: 'proj-3', name: 'other' }),
    ]);
    const itemFor = (id: string, projectId: string): InboxItem => ({
      ...inboxItem(id, 'pending'),
      automation: { ...automation, id: `auto-${projectId}`, projectId },
      thread: { id: `thread-${id}`, projectId, title: `Thread ${id}`, status: 'completed' },
    });
    seedAutomations({
      automations: [
        automation,
        { ...automation, id: 'auto-proj-2', projectId: 'proj-2' },
        { ...automation, id: 'auto-proj-3', projectId: 'proj-3' },
      ],
      inbox: [
        itemFor('run-p1', 'proj-1'),
        itemFor('run-p2', 'proj-2'),
        itemFor('run-p3', 'proj-3'),
      ],
    });

    renderAt('/inbox?projects=proj-1,proj-2');
    expect(screen.getByTestId('inbox-row-run-p1')).toBeInTheDocument();
    expect(screen.getByTestId('inbox-row-run-p2')).toBeInTheDocument();
    expect(screen.queryByTestId('inbox-row-run-p3')).toBeNull();

    // Its search looks in the same projects, and clearing its filters keeps the scope.
    fireEvent.click(screen.getByTestId('inbox-search-open'));
    expect(screen.queryByTestId('inbox-clear-filters')).toBeNull();
    await flushAsyncUpdates();
    fireEvent.click(screen.getByTestId('inbox-findings-with'));
    expect(screen.queryByTestId('inbox-row-run-p3')).toBeNull();
    fireEvent.click(screen.getByTestId('inbox-clear-filters'));
    expect(screen.queryByTestId('inbox-clear-filters')).toBeNull();
    expect(screen.queryByTestId('inbox-row-run-p3')).toBeNull();
    expect(decodeURIComponent(screen.getByTestId('location').textContent ?? '')).toBe(
      '/inbox?projects=proj-1,proj-2',
    );
  });
});
