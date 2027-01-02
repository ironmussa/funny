import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
  vi,
  mock,
} from 'bun:test';

// Window events must go through jsdom (see the helper).
import type { GitStatusInfo, AgentModel, ThreadStatus } from '@funny/shared';
import { AUTO_MODEL } from '@funny/shared/models';
import { mocked, waitFor } from '@funny/test-kit';
import { okAsync, ResultAsync } from 'neverthrow';

const {
  mockNotifyDirty,
  mockGitWorkflowEnded,
  mockFetchProjectBranches,
  mockSetRunnerStatus,
  mockEmitPtyData,
  mockAppendCommandOutput,
  mockMarkCommandExited,
  mockRemoveTab,
  mockDispatchTestEvent,
  mockDispatchBrowserSessionEvent,
  mockStartCommit,
  mockReplaceSteps,
  mockFinishCommit,
  mockSetFailedWorkflow,
  mockActiveCommits,
  mockToastSuccess,
  mockToastError,
  mockShowAgentNotification,
  mockSetTabError,
} = (() => {
  const mockActiveCommits: Record<string, { workflowId?: string }> = {};
  return {
    mockNotifyDirty: vi.fn(),
    mockGitWorkflowEnded: vi.fn(),
    mockFetchProjectBranches: vi.fn(),
    mockSetRunnerStatus: vi.fn(),
    mockEmitPtyData: vi.fn(),
    mockAppendCommandOutput: vi.fn(),
    mockMarkCommandExited: vi.fn(),
    mockRemoveTab: vi.fn(),
    mockDispatchTestEvent: vi.fn(),
    mockDispatchBrowserSessionEvent: vi.fn(),
    mockStartCommit: vi.fn(),
    mockReplaceSteps: vi.fn(),
    mockFinishCommit: vi.fn(),
    mockSetFailedWorkflow: vi.fn(),
    mockActiveCommits,
    mockToastSuccess: vi.fn(),
    mockToastError: vi.fn(),
    mockShowAgentNotification: vi.fn(),
    mockSetTabError: vi.fn(),
  };
})();

mock.module('@/stores/commit-progress-store', () => ({
  useCommitProgressStore: {
    getState: () => ({
      startCommit: mockStartCommit,
      replaceSteps: mockReplaceSteps,
      finishCommit: mockFinishCommit,
      setFailedWorkflow: mockSetFailedWorkflow,
      activeCommits: mockActiveCommits,
    }),
  },
}));

mock.module('@/stores/review-pane-store', () => ({
  useReviewPaneStore: {
    getState: () => ({ notifyDirty: mockNotifyDirty }),
  },
}));

mock.module('@/data/git/commands', () => ({ gitWorkflowEnded: mockGitWorkflowEnded }));

mock.module('@/data/projects/branches', () => ({
  fetchProjectBranches: mockFetchProjectBranches,
}));

mock.module('@/stores/runner-status-store', () => ({
  useRunnerStatusStore: {
    getState: () => ({ setStatus: mockSetRunnerStatus }),
  },
}));

mock.module('@/stores/terminal-store', () => ({
  useTerminalStore: {
    getState: () => ({
      emitPtyData: mockEmitPtyData,
      appendCommandOutput: mockAppendCommandOutput,
      markCommandExited: mockMarkCommandExited,
      removeTab: mockRemoveTab,
      setTabError: mockSetTabError,
      updateCommandMetrics: vi.fn(),
    }),
  },
}));

const gitActionOverrides = (() => {
  const overrides: Record<string, (...args: any[]) => unknown> = {};
  return overrides;
})();
const actualDataGitStatusActions = { ...(await import('@/data/git/actions')) };
mock.module('@/data/git/actions', () => {
  const real = actualDataGitStatusActions;
  const wrapped: Record<string, (...args: any[]) => unknown> = {};
  for (const [name, fn] of Object.entries(real)) {
    wrapped[name] = (...args) => (gitActionOverrides[name] ?? fn)(...args);
  }
  return wrapped;
});

mock.module('@/hooks/dispatch-test-events', () => ({
  dispatchTestEvent: mockDispatchTestEvent,
}));

mock.module('@/hooks/dispatch-browser-session-events', () => ({
  dispatchBrowserSessionEvent: mockDispatchBrowserSessionEvent,
}));

mock.module('@/components/ui/toast', () => ({
  toast: {
    error: mockToastError,
    success: mockToastSuccess,
  },
}));

mock.module('@/hooks/use-notifications', () => ({
  showAgentNotification: mockShowAgentNotification,
}));

mock.module('@/hooks/use-preview-window', () => ({
  closePreviewForCommand: vi.fn(),
}));

mock.module('@/stores/settings-store', () => ({
  useSettingsStore: {
    getState: () => ({
      notificationsEnabled: true,
      notificationSoundEnabled: false,
    }),
  },
}));

const actualStoresThreadStoreInternals = { ...(await import('@/stores/thread-store-internals')) };
mock.module('@/stores/thread-store-internals', () => {
  const actual = actualStoresThreadStoreInternals;
  return {
    ...actual,
    getNavigate: () => vi.fn(),
    getProjectIdForThread: vi.fn(() => 'p1'),
  };
});

import { fetchForProject } from '@/data/git/actions';
import { readThreadGitStatus } from '@/data/git/read';
import { declareProjectRoot, resetGitStatusScopes, setGitStatusScope } from '@/data/git/scopes';
import { seedGitStatus } from '@/data/git/testing';
import { getDataLayer } from '@/data/runtime';
import { readThreadIndex } from '@/data/threads/read';
import {
  buildThread,
  buildThreadWithMessages,
  seedProjectThreads,
  withThreadIndex,
} from '@/data/threads/testing';
import {
  dispatchRealtimeEvent,
  clearWSDispatchState,
  registerSocketIOHandlers,
  unregisterSocketIOHandlers,
} from '@/hooks/ws-event-dispatch';
import { gitApi } from '@/lib/api/git';
import { subscribeUncommittedStatsChanged } from '@/lib/git-history-invalidation';
import { setThreadRoute } from '@/lib/thread-focus';
import { useProjectStore } from '@/stores/project-store';
import { useThreadStore } from '@/stores/thread-store';
import { getProjectIdForThread } from '@/stores/thread-store-internals';
import { useUIStore } from '@/stores/ui-store';

import { buildMessage, buildRecordingSocket, buildThreadEvent } from '../helpers/builders-stores';

function captureHandlers() {
  const { socket, handlers } = buildRecordingSocket();
  registerSocketIOHandlers(socket);
  return handlers;
}

// A git event refreshes the thread's status; keep that request off the network.
const gitStatusSpy: Array<{ mockRestore: () => void }> = [];
beforeAll(() => {
  gitStatusSpy.push(
    spyOn(gitApi, 'getGitStatus').mockImplementation(
      () => Promise.resolve({ isOk: () => false, isErr: () => true }) as never,
    ),
  );
});
afterAll(() => {
  for (const spy of gitStatusSpy.splice(0)) spy.mockRestore();
});

describe('ws-event-dispatch — thread/git/terminal events', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedGitStatus([]);
    useProjectStore.setState({ selectedProjectId: null });
  });

  afterEach(() => {
    for (const name of Object.keys(gitActionOverrides)) delete gitActionOverrides[name];
    clearWSDispatchState();
    setThreadRoute({ threadId: null, grid: false });
    useUIStore.setState({ gridSelectedThreadId: null });
  });

  test('thread:updated applies status, refresh hooks, and permissionMode patch', async () => {
    const statusCalls: Array<{ tid: string; data: unknown }> = [];
    const refreshLists = vi.fn();
    const resync = vi.fn();

    useThreadStore.setState(
      withThreadIndex({
        threadsById: { t1: buildThread({ permissionMode: 'ask' }) },
        threadDataById: { t1: buildThreadWithMessages({ permissionMode: 'ask' }) },
        selectedThreadId: 't1',
        activeThread: buildThreadWithMessages({ permissionMode: 'ask' }),
        handleWSStatus: (tid: string, data: unknown) => {
          statusCalls.push({ tid, data });
        },
        refreshLoadedThreadLists: refreshLists,
        resyncThread: resync,
      }),
    );

    const handlers = captureHandlers();
    handlers['thread:updated']({
      threadId: 't1',
      data: { status: 'completed', branch: 'feat/x', permissionMode: 'plan' },
    });

    expect(statusCalls).toEqual([{ tid: 't1', data: { status: 'completed' } }]);
    expect(refreshLists).toHaveBeenCalled();
    expect(resync).toHaveBeenCalledWith('t1');
    expect(readThreadIndex().threadsById.t1.permissionMode).toBe('plan');
    expect(useThreadStore.getState().threadDataById.t1.permissionMode).toBe('plan');
    expect(useThreadStore.getState().activeThread?.permissionMode).toBe('plan');
  });

  test('thread:updated puts the routed model on the newest message sent with auto', () => {
    const thread = buildThreadWithMessages({
      model: AUTO_MODEL,
      messages: [
        { id: 'm1', threadId: 't1', role: 'user', content: 'a', timestamp: '1', model: AUTO_MODEL },
        { id: 'm2', threadId: 't1', role: 'user', content: 'b', timestamp: '2', model: AUTO_MODEL },
        { id: 'm3', threadId: 't1', role: 'assistant', content: 'c', timestamp: '3' },
      ],
    });
    useThreadStore.setState(
      withThreadIndex({
        threadsById: { t1: buildThread({ model: AUTO_MODEL }) },
        threadDataById: { t1: thread },
        selectedThreadId: 't1',
        activeThread: thread,
      }),
    );
    const send = (routedModel: string) =>
      captureHandlers()['thread:updated']({ threadId: 't1', data: { routedModel } });
    const models = () =>
      useThreadStore.getState().threadDataById.t1.messages.map((message) => message.model);

    send('haiku-5.5');
    expect(models()).toEqual([AUTO_MODEL, 'haiku-5.5', undefined]);
    // The thread itself stays on the automatic model, and a second event changes nothing.
    send('opus-5.6');
    expect(models()).toEqual([AUTO_MODEL, 'haiku-5.5', undefined]);
    expect(readThreadIndex().threadsById.t1.model).toBe(AUTO_MODEL);
  });

  test('thread:updated puts the routed model on the newest message when older pages pushed it out', () => {
    const newest = {
      id: 'm9',
      threadId: 't1',
      role: 'user' as const,
      content: 'z',
      timestamp: '9',
      model: AUTO_MODEL as AgentModel,
    };
    const thread = buildThreadWithMessages({
      model: AUTO_MODEL,
      // An earlier turn whose route request failed still says Auto.
      messages: [{ ...newest, id: 'm1', timestamp: '1' }],
      hasMoreAfter: true,
      lastUserMessage: newest,
    });
    useThreadStore.setState(
      withThreadIndex({
        threadsById: { t1: buildThread({ model: AUTO_MODEL }) },
        threadDataById: { t1: thread },
        selectedThreadId: 't1',
        activeThread: thread,
      }),
    );
    captureHandlers()['thread:updated']({ threadId: 't1', data: { routedModel: 'opus-5.6' } });
    const { messages, lastUserMessage } = useThreadStore.getState().threadDataById.t1;
    expect(lastUserMessage?.model).toBe('opus-5.6');
    expect(messages[0]?.model).toBe(AUTO_MODEL);
  });

  // Regression: after a follow-up switched provider and model, the context
  // ring's account header still named the previous provider.
  test('thread:updated patches provider and model on the row and the payload', () => {
    useThreadStore.setState(
      withThreadIndex({
        threadsById: { t1: buildThread({ provider: 'antigravity' as any, model: 'x' as any }) },
        threadDataById: { t1: buildThreadWithMessages({ provider: 'antigravity' as any }) },
        selectedThreadId: 't1',
        activeThread: buildThreadWithMessages({ provider: 'antigravity' as any }),
      }),
    );

    captureHandlers()['thread:updated']({
      threadId: 't1',
      data: { provider: 'claude', model: 'opus' },
    });

    expect(readThreadIndex().threadsById.t1.provider).toBe('claude');
    expect(readThreadIndex().threadsById.t1.model).toBe('opus');
    expect(useThreadStore.getState().threadDataById.t1.provider).toBe('claude');
    expect(useThreadStore.getState().activeThread?.provider).toBe('claude');
  });

  test('thread:updated patches a generated title on the row and the payload', () => {
    useThreadStore.setState(
      withThreadIndex({
        threadsById: { t1: buildThread({ title: 'please fix the login' }) },
        threadDataById: { t1: buildThreadWithMessages({ title: 'please fix the login' }) },
        selectedThreadId: 't1',
        activeThread: buildThreadWithMessages({ title: 'please fix the login' }),
      }),
    );

    captureHandlers()['thread:updated']({ threadId: 't1', data: { title: 'Fix login' } });

    expect(readThreadIndex().threadsById.t1.title).toBe('Fix login');
    expect(useThreadStore.getState().threadDataById.t1.title).toBe('Fix login');
    expect(useThreadStore.getState().activeThread?.title).toBe('Fix login');
  });

  // Regression: a local thread's agent checked out another branch; the thread
  // showed it, but the review pane kept the project's old branch (it reads the
  // project's branch listing, which nothing refetched).
  test("thread:updated with a new branch refetches the thread's project branches", () => {
    useThreadStore.setState(
      withThreadIndex({
        threadsById: { t1: buildThread({ projectId: 'p1' }) },
        refreshLoadedThreadLists: vi.fn(),
        resyncThread: vi.fn(),
      }),
    );

    captureHandlers()['thread:updated']({ threadId: 't1', data: { branch: 'produccion' } });

    expect(mockFetchProjectBranches).toHaveBeenCalledWith('p1', { force: true });
  });

  test('thread:updated without a branch leaves the project branches alone', () => {
    useThreadStore.setState(
      withThreadIndex({ threadsById: { t1: buildThread({ projectId: 'p1' }) } }),
    );

    captureHandlers()['thread:updated']({ threadId: 't1', data: { permissionMode: 'plan' } });

    expect(mockFetchProjectBranches).not.toHaveBeenCalled();
  });

  test('thread:updated archived flag refetches the thread lists', async () => {
    const refreshLists = vi.fn();
    useThreadStore.setState({
      refreshLoadedThreadLists: refreshLists,
    });

    captureHandlers()['thread:updated']({
      threadId: 't1',
      data: { archived: true },
    });

    expect(refreshLists).toHaveBeenCalled();
  });

  test('thread:updated with a cleared worktree reloads the open thread', () => {
    const refreshLists = vi.fn();
    const resync = vi.fn();
    useThreadStore.setState({
      selectedThreadId: 't1',
      refreshLoadedThreadLists: refreshLists,
      resyncThread: resync,
    });

    // A merged factory run's cleanup removes the worktree: both fields become null.
    captureHandlers()['thread:updated']({
      threadId: 't1',
      data: { worktreePath: null, branch: null },
    });

    expect(refreshLists).toHaveBeenCalled();
    expect(resync).toHaveBeenCalledWith('t1');
  });

  // Which one is refetched now and which one when it reappears is the store's decision.
  test('thread:updated resync names the thread, open or not', () => {
    const resync = vi.fn();
    useThreadStore.setState({ selectedThreadId: 't1', resyncThread: resync });

    captureHandlers()['thread:updated']({ threadId: 't2', data: { resync: true } });

    expect(resync.mock.calls).toEqual([['t2']]);
  });

  test('thread:stage-changed routes to handleWSStageChanged with mapped data', async () => {
    const stageCalls: Array<{ tid: string; data: unknown }> = [];
    useThreadStore.setState({
      handleWSStageChanged: (tid, data) => {
        stageCalls.push({ tid, data });
      },
    });

    captureHandlers()['thread:stage-changed']({
      threadId: 't1',
      data: { fromStage: 'in_progress', toStage: 'review', projectId: 'p1' },
    });

    expect(stageCalls).toEqual([
      { tid: 't1', data: { fromStage: 'in_progress', toStage: 'review', projectId: 'p1' } },
    ]);
  });

  test('git:status updates git store and marks review pane dirty', async () => {
    seedProjectThreads({ p1: [buildThread({ id: 't1', branch: 'main' })] });
    const status = {
      threadId: 't1',
      branchKey: 'p1:main',
      state: 'dirty' as const,
      dirtyFileCount: 2,
      unpushedCommitCount: 0,
      unpulledCommitCount: 0,
      hasRemoteBranch: true,
      isMergedIntoBase: false,
      linesAdded: 3,
      linesDeleted: 1,
      uncommitted: { linesAdded: 3, linesDeleted: 1 },
    };

    captureHandlers()['git:status']({
      threadId: 't1',
      data: { statuses: [status] },
    });

    await waitFor(() => {
      expect(mockNotifyDirty).toHaveBeenCalledWith('t1', undefined);
    });

    expect(readThreadGitStatus('t1')).toMatchObject({ dirtyFileCount: 2, linesAdded: 3 });
  });

  test('git:status with prOnly updates the store without marking review dirty', async () => {
    const thread = buildThread({ id: 't1', branch: 'feature' });
    seedProjectThreads({ p1: [thread] });
    seedGitStatus([[thread, { state: 'dirty', dirtyFileCount: 2, linesAdded: 3 }]]);
    captureHandlers()['git:status']({
      threadId: 't1',
      data: {
        prOnly: true,
        statuses: [
          {
            threadId: 't1',
            branchKey: 'p1:feature',
            state: 'clean' as const,
            dirtyFileCount: 0,
            unpushedCommitCount: 0,
            unpulledCommitCount: 0,
            hasRemoteBranch: true,
            isMergedIntoBase: false,
            linesAdded: 0,
            linesDeleted: 0,
            prNumber: 42,
          },
        ],
      },
    });

    await waitFor(() => {
      // The status it came with is as old as the lookup: only the pull request is news.
      expect(readThreadGitStatus('t1')).toMatchObject({ prNumber: 42, linesAdded: 3 });
    });
    expect(mockNotifyDirty).not.toHaveBeenCalled();
  });

  test('git:refs-updated only refreshes active slices for the matching project', () => {
    const fetchForThread = vi.fn();
    const fetchProjectStatus = vi.fn();
    const fetchForProject = vi.fn();
    Object.assign(gitActionOverrides, { fetchForThread, fetchProjectStatus, fetchForProject });
    // The grid's selected column, with another thread left selected by a past page.
    useThreadStore.setState({ selectedThreadId: 't-last' });
    setThreadRoute({ threadId: null, grid: true });
    useUIStore.setState({ gridSelectedThreadId: 't1' });
    useProjectStore.setState({ selectedProjectId: 'p1' });
    mocked(getProjectIdForThread).mockReturnValue('p1');
    const handler = captureHandlers()['git:refs-updated'];
    const hideRoot = declareProjectRoot('p1', getDataLayer());

    handler({ threadId: '', data: { projectId: 'p2' } });

    expect(fetchForThread).not.toHaveBeenCalled();
    expect(fetchProjectStatus).not.toHaveBeenCalled();
    expect(fetchForProject).toHaveBeenCalledWith('p2');

    handler({ threadId: '', data: { projectId: 'p1' } });

    expect(fetchForThread.mock.calls).toEqual([['t1', true]]);
    expect(fetchProjectStatus.mock.calls).toEqual([['p1', true]]);
    expect(fetchForProject).toHaveBeenCalledWith('p1');

    // No view shows the project's folder apart from its threads.
    hideRoot();
    handler({ threadId: '', data: { projectId: 'p1' } });
    expect(fetchProjectStatus).toHaveBeenCalledTimes(1);
  });

  // Regression: the open thread was asked for by its id and again with its project.
  test('git:refs-updated asks for the open thread and the listed ones in one request', async () => {
    seedProjectThreads({
      p1: [buildThread({ id: 't1', branch: 'main' }), buildThread({ id: 't2', branch: 'dev' })],
    });
    setGitStatusScope('list', { p1: ['t1', 't2'] });
    const asked = vi.fn();
    const spy = spyOn(gitApi, 'getGitStatuses').mockImplementation((_projectId, _signal, ids) => {
      asked(ids);
      return okAsync({ statuses: [] });
    });
    try {
      setThreadRoute({ threadId: 't1', grid: false });
      mocked(getProjectIdForThread).mockReturnValue('p1');
      captureHandlers()['git:refs-updated']({ threadId: '', data: { projectId: 'p1' } });
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(asked.mock.calls).toEqual([[['t1', 't2']]]);
    } finally {
      spy.mockRestore();
      resetGitStatusScopes();
    }
  });

  describe('a notice that names the folders', () => {
    const asked: Array<string[] | undefined> = [];
    let spies: Array<{ mockRestore(): void }> = [];
    const root = vi.fn();
    beforeEach(() => {
      asked.length = 0;
      root.mockClear();
      seedProjectThreads({
        p1: [
          buildThread({ id: 'local', branch: 'main' }),
          buildThread({ id: 'one', branch: 'a', mode: 'worktree', worktreePath: '/tree' }),
          buildThread({ id: 'two', branch: 'b', mode: 'worktree', worktreePath: '/tree/' }),
          buildThread({ id: 'other', branch: 'c', mode: 'worktree', worktreePath: '/other' }),
        ],
      });
      setGitStatusScope('list', { p1: ['local', 'one', 'other', 'two'] });
      setThreadRoute({ threadId: 'one', grid: false });
      mocked(getProjectIdForThread).mockReturnValue('p1');
      Object.assign(gitActionOverrides, { fetchProjectStatus: root });
      spies = [
        spyOn(gitApi, 'getGitStatuses').mockImplementation((_projectId, _signal, ids) => {
          asked.push(ids);
          return okAsync({ statuses: [] });
        }),
      ];
    });
    afterEach(() => {
      for (const spy of spies) spy.mockRestore();
      resetGitStatusScopes();
    });
    const told = async (checkouts?: string[]) => {
      captureHandlers()['git:refs-updated']({
        threadId: '',
        data: {
          projectId: 'p1',
          changed: ['status'],
          ...(checkouts && { checkouts: checkouts.map((key) => ({ key, changed: ['files'] })) }),
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 5));
    };

    test('reads again only the threads that work there, in one request', async () => {
      await told(['p1:/tree']);
      expect(asked).toEqual([['one', 'two']]);
      await told(['p1:/nobody-shows-it']);
      expect(asked).toHaveLength(1);
      expect(root).not.toHaveBeenCalled();
    });

    test("the project's folder is read again where it is shown", async () => {
      const hide = declareProjectRoot('p1', getDataLayer());
      await told(['p1:root']);
      hide();
      expect(asked).toEqual([['local']]);
      expect(root).toHaveBeenCalledWith('p1', true);
    });

    test('a notice that names none: everything shown of the project', async () => {
      await told();
      expect(asked).toEqual([['local', 'one', 'other', 'two']]);
    });

    test('a status tells the other views of its folder', async () => {
      const status: GitStatusInfo = {
        threadId: 'two',
        branchKey: 'wt:p1:b:two',
        state: 'dirty',
        dirtyFileCount: 1,
        unpushedCommitCount: 0,
        unpulledCommitCount: 0,
        hasRemoteBranch: false,
        isMergedIntoBase: false,
        linesAdded: 1,
        linesDeleted: 0,
      };
      const checkouts = [{ key: 'p1:/tree', changed: ['files', 'commits'] }];
      captureHandlers()['git:status']({ threadId: 'two', data: { statuses: [status], checkouts } });
      await waitFor(() => expect(mockNotifyDirty).toHaveBeenCalledWith('two', ['p1:/tree']));
    });
  });

  test('git:refs-updated with changed diff refreshes only the review pane', async () => {
    const fetchForThread = vi.fn();
    const fetchProjectStatus = vi.fn();
    const fetchForProject = vi.fn();
    Object.assign(gitActionOverrides, { fetchForThread, fetchProjectStatus, fetchForProject });
    const handler = captureHandlers()['git:refs-updated'];

    // One at a time: concurrent dynamic imports of a mocked module can resolve
    // the second to the real module under vitest.
    handler({ threadId: 't1', data: { projectId: 'p1', changed: ['diff'] } });
    await waitFor(() => expect(mockNotifyDirty).toHaveBeenCalledWith('t1', undefined));
    // Project-mode summaries carry no thread: the pane keys on the project id.
    handler({ threadId: '', data: { projectId: 'p2', changed: ['diff'] } });
    await waitFor(() => expect(mockNotifyDirty).toHaveBeenCalledWith('p2', undefined));
    expect(fetchForThread).not.toHaveBeenCalled();
    expect(fetchProjectStatus).not.toHaveBeenCalled();
    expect(fetchForProject).not.toHaveBeenCalled();
    expect(mockFetchProjectBranches).not.toHaveBeenCalled();
  });

  test('git:refs-updated with changed branches refetches the branch listing', () => {
    const fetchForProject = vi.fn();
    Object.assign(gitActionOverrides, { fetchForProject });
    captureHandlers()['git:refs-updated']({
      threadId: '',
      data: { projectId: 'p1', changed: ['branches'] },
    });

    expect(mockFetchProjectBranches).toHaveBeenCalledWith('p1', { force: true });
    expect(fetchForProject).not.toHaveBeenCalled();
  });

  test('a moved ref refreshes the status of the idle threads listed, at most every 10 s', () => {
    vi.useFakeTimers();
    try {
      const fetchForProject = vi.fn();
      Object.assign(gitActionOverrides, { fetchForProject });
      const handler = captureHandlers()['git:refs-updated'];
      const moved = { threadId: '', data: { projectId: 'p-moved', changed: ['history'] } };

      handler(moved);
      expect(fetchForProject.mock.calls).toEqual([['p-moved', true]]);

      // A burst: one more read, after the interval.
      handler(moved);
      handler(moved);
      expect(fetchForProject).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(10_000);
      expect(fetchForProject).toHaveBeenCalledTimes(2);

      vi.advanceTimersByTime(20_000);
      expect(fetchForProject).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('a moved ref whose branches are named', () => {
    /** The thread ids each status request asked for; null for the whole list. */
    const asked: Array<string[] | null> = [];
    let project = 0;
    let statuses: { mockRestore: () => void };

    beforeEach(() => {
      vi.useFakeTimers();
      asked.length = 0;
      // The interval is kept per project: each test has its own.
      const projectId = `p-named-${++project}`;
      statuses = spyOn(gitApi, 'getGitStatuses').mockImplementation((_projectId, _signal, ids) => {
        asked.push(ids ?? null);
        return okAsync({ statuses: [] });
      });
      const rows = [
        buildThread({ id: 'on-a', projectId, branch: 'a', baseBranch: 'master' }),
        buildThread({ id: 'on-b', projectId, branch: 'b', baseBranch: 'master' }),
        buildThread({ id: 'stacked', projectId, branch: 'c', baseBranch: 'a' }),
        buildThread({ id: 'box', projectId, branch: 'a', runtime: 'sandbox' }),
        buildThread({
          id: 'tree',
          projectId,
          mode: 'worktree',
          branch: 'd',
          baseBranch: 'master',
          worktreePath: '/trees/funny-tree',
        }),
        buildThread({ id: 'off-screen', projectId, branch: 'a', baseBranch: 'master' }),
      ];
      useThreadStore.setState(
        withThreadIndex({
          threadsById: Object.fromEntries(rows.map((row) => [row.id, row])),
          // `off-screen` came with a board column's later page, not with the project's list.
          threadIdsByProject: { [projectId]: rows.slice(0, -1).map((row) => row.id) },
        }),
      );
      setGitStatusScope('list', { [projectId]: ['box', 'on-a', 'on-b', 'stacked', 'tree'] });
    });
    afterEach(() => {
      vi.advanceTimersByTime(60_000);
      vi.useRealTimers();
      statuses.mockRestore();
      resetGitStatusScopes();
    });

    /** Send the event and let its request start. */
    async function moved(movedBranches?: string[], movedWorktrees?: string[]) {
      captureHandlers()['git:refs-updated']({
        threadId: '',
        data: {
          projectId: `p-named-${project}`,
          changed: ['history'],
          movedBranches,
          movedWorktrees,
        },
      });
      await started();
    }
    async function started() {
      for (let i = 0; i < 20; i++) await Promise.resolve();
    }
    async function endInterval() {
      vi.advanceTimersByTime(10_000);
      await started();
    }

    test('asks only for the shown threads on them or based on them', async () => {
      await moved(['a']);
      expect(asked).toEqual([['on-a', 'stacked']]);
    });

    test('asks for nothing when no shown thread is concerned, and holds back nothing', async () => {
      await moved(['elsewhere']);
      await moved([]);
      expect(asked).toEqual([]);
      await moved(['b']);
      expect(asked).toEqual([['on-b']]);
    });

    test('a view of the whole project asks for every thread held of it, listed or not', async () => {
      setGitStatusScope('board', { [`p-named-${project}`]: 'all' });
      // Another view shows a thread whose row is not here: it may be concerned.
      setGitStatusScope('list', { [`p-named-${project}`]: ['unknown'] });
      await moved(['a']);
      expect(asked).toEqual([['off-screen', 'on-a', 'stacked', 'unknown']]);
    });

    test('a worktree that left the branch of its thread is asked for', async () => {
      await moved(['elsewhere'], ['funny-tree']);
      expect(asked).toEqual([['tree']]);
    });

    test('more threads than a request can name are asked for as the whole project', async () => {
      const shown = Array.from({ length: 201 }, (_, i) => `unknown-${i}`);
      setGitStatusScope('list', { [`p-named-${project}`]: shown });
      await moved(['a']);
      expect(asked).toEqual([null]);
    });

    test('leaves the other statuses, and a list request in flight, alone', async () => {
      const projectId = `p-named-${project}`;
      const status = (threadId: string, linesAdded: number): GitStatusInfo => ({
        threadId,
        branchKey: '',
        state: 'clean',
        dirtyFileCount: 0,
        unpushedCommitCount: 0,
        unpulledCommitCount: 0,
        hasRemoteBranch: false,
        isMergedIntoBase: false,
        linesAdded,
        linesDeleted: 0,
        againstBase: { linesAdded, linesDeleted: 0 },
      });
      const shownLines = () =>
        ['on-a', 'on-b'].map((threadId) => readThreadGitStatus(threadId)?.linesAdded);
      const onB = buildThread({ id: 'on-b', projectId, branch: 'b', baseBranch: 'master' });
      seedGitStatus([[onB, status('on-b', 1)]]);
      let answerList!: (statuses: GitStatusInfo[]) => void;
      const list = new Promise<GitStatusInfo[]>((resolve) => (answerList = resolve));
      statuses.mockRestore();
      statuses = spyOn(gitApi, 'getGitStatuses').mockImplementation((_projectId, _signal, ids) =>
        ids?.includes('on-b')
          ? ResultAsync.fromSafePromise(list.then((answered) => ({ statuses: answered })))
          : okAsync({ statuses: [status('on-a', 7)] }),
      );

      const whole = fetchForProject(projectId, true);
      await moved(['a']);
      expect(shownLines()).toEqual([7, 1]);

      // The older list request still lands, but not over the newer answer.
      answerList([status('on-a', 3), status('on-b', 4)]);
      await whole;
      expect(shownLines()).toEqual([7, 4]);
    });

    test('the moves within the interval are asked for together', async () => {
      await moved(['b']);
      await moved(['c']);
      await moved(['b']);
      expect(asked).toEqual([['on-b']]);
      await endInterval();
      expect(asked).toEqual([['on-b'], ['on-b', 'stacked']]);
      await endInterval();
      expect(asked).toHaveLength(2);
    });

    test('one move without names within the interval asks for every shown thread', async () => {
      await moved(['b']);
      await moved();
      await moved(['c']);
      await endInterval();
      expect(asked).toEqual([['on-b'], ['box', 'on-a', 'on-b', 'stacked', 'tree']]);
    });
  });

  test("a thread's new pull request badge does not read the whole list", () => {
    const fetchForProject = vi.fn();
    Object.assign(gitActionOverrides, { fetchForProject });
    captureHandlers()['git:refs-updated']({
      threadId: 't1',
      data: { projectId: 'p-badge', changed: ['history'] },
    });
    expect(fetchForProject).not.toHaveBeenCalled();
  });

  test('changed uncommitted stats reach the graph of the view with the branches named', () => {
    const seen = vi.fn();
    const unsubscribe = subscribeUncommittedStatsChanged(seen);
    try {
      const handler = captureHandlers()['git:refs-updated'];
      const changed = ['uncommitted-stats'];
      handler({ threadId: 't1', data: { projectId: 'p1', changed, branches: ['feat/x', 'b'] } });
      handler({ threadId: '', data: { projectId: 'p1', changed, branches: ['c'] } });
      // An older runner names none.
      handler({ threadId: '', data: { projectId: 'p1', changed } });
      expect(seen.mock.calls).toEqual([
        ['t1', ['feat/x', 'b']],
        ['p1', ['c']],
        ['p1', undefined],
      ]);
    } finally {
      unsubscribe();
    }
  });

  test('git:refs-updated with changed status refreshes git status slices', () => {
    const fetchForProject = vi.fn();
    Object.assign(gitActionOverrides, { fetchForProject });
    captureHandlers()['git:refs-updated']({
      threadId: '',
      data: { projectId: 'p1', changed: ['status'] },
    });

    expect(fetchForProject).toHaveBeenCalledWith('p1');
  });

  test('thread:created loads project threads when projectId is present', async () => {
    const loadProject = vi.fn();
    useThreadStore.setState({ loadThreadsForProject: loadProject });

    captureHandlers()['thread:created']({
      threadId: 't-new',
      data: { projectId: 'p1' },
    });

    expect(loadProject).toHaveBeenCalledWith('p1');
  });

  test('thread:created ignores scratch threads without projectId', async () => {
    const loadProject = vi.fn();
    useThreadStore.setState({ loadThreadsForProject: loadProject });

    captureHandlers()['thread:created']({
      threadId: 's1',
      data: { projectId: '' },
    });

    expect(loadProject).not.toHaveBeenCalled();
  });

  test('thread:event appends to active thread events without duplicates', async () => {
    useThreadStore.setState({
      activeThread: {
        ...buildThreadWithMessages(),
        threadEvents: [buildThreadEvent({ id: 'ev-1' })],
      },
    });

    captureHandlers()['thread:event']({
      threadId: 't1',
      data: { event: { id: 'ev-2', type: 'status' } },
    });

    await waitFor(() => {
      const events = useThreadStore.getState().activeThread?.threadEvents ?? [];
      expect(events.map((e: { id: string }) => e.id)).toEqual(['ev-1', 'ev-2']);
    });

    captureHandlers()['thread:event']({
      threadId: 't1',
      data: { event: { id: 'ev-2', type: 'status' } },
    });

    await waitFor(() => {
      const events = useThreadStore.getState().activeThread?.threadEvents ?? [];
      expect(events).toHaveLength(2);
    });
  });

  test('thread:event drops a turn_outcome broadcast already loaded under its stored id', async () => {
    const data = JSON.stringify({
      userMessageId: 'u1',
      status: 'stopped',
      completedAt: '2026-11-28T09:49:26.058Z',
    });
    useThreadStore.setState({
      activeThread: {
        ...buildThreadWithMessages(),
        threadEvents: [buildThreadEvent({ id: 'stored-id', type: 'turn_outcome', data })],
      },
    });

    captureHandlers()['thread:event']({
      threadId: 't1',
      data: { event: { id: 'broadcast-id', type: 'turn_outcome', data } },
    });
    captureHandlers()['thread:event']({
      threadId: 't1',
      data: { event: { id: 'ev-2', type: 'status' } },
    });

    await waitFor(() => {
      const events = useThreadStore.getState().activeThread?.threadEvents ?? [];
      expect(events.map((e: { id: string }) => e.id)).toEqual(['stored-id', 'ev-2']);
    });
  });

  /** The prompt's id after a failed outcome arrives for it, in a thread of this status. */
  const promptIdAfterFailedOutcome = async (status: ThreadStatus) => {
    const prompt = buildMessage({ id: 'optimistic-1', role: 'user', content: 'hola' });
    const thread = {
      ...buildThreadWithMessages(),
      status,
      messages: [prompt],
      lastUserMessage: prompt,
      threadEvents: [],
    };
    useThreadStore.setState({ activeThread: thread, threadDataById: { t1: thread } });
    const data = JSON.stringify({
      userMessageId: 'stored-1',
      status: 'failed',
      completedAt: '2026-11-28T09:49:26.058Z',
      error: 'Grok is turned off',
    });

    captureHandlers()['thread:event']({
      threadId: 't1',
      data: { event: { id: 'ev-1', type: 'turn_outcome', data } },
    });

    await waitFor(() =>
      expect(useThreadStore.getState().threadDataById.t1.threadEvents).toHaveLength(1),
    );
    return useThreadStore.getState().threadDataById.t1.messages[0].id;
  };

  test('a failed outcome gives the prompt sent from this tab the id it was stored by', async () => {
    expect(await promptIdAfterFailedOutcome('failed')).toBe('stored-1');
  });

  test('a failed outcome leaves the prompt of a run that started since alone', async () => {
    expect(await promptIdAfterFailedOutcome('running')).toBe('optimistic-1');
  });

  test('worktree:setup and worktree:setup_complete route to thread store handlers', async () => {
    const setupCalls: unknown[] = [];
    const completeCalls: unknown[] = [];
    useThreadStore.setState({
      handleWSWorktreeSetup: (tid, data) => {
        setupCalls.push({ tid, data });
      },
      handleWSWorktreeSetupComplete: (tid, data) => {
        completeCalls.push({ tid, data });
      },
    });

    const handlers = captureHandlers();
    handlers['worktree:setup']({
      threadId: 't1',
      data: { step: 'clone', label: 'Cloning', status: 'running' },
    });
    handlers['worktree:setup_complete']({
      threadId: 't1',
      data: { ok: true },
    });

    expect(setupCalls).toHaveLength(1);
    expect(completeCalls).toEqual([{ tid: 't1', data: { ok: true } }]);
  });

  test('runner:status updates runner status store for online/offline', async () => {
    captureHandlers()['runner:status']({ threadId: '', data: { status: 'online' } });
    await waitFor(() => {
      expect(mockSetRunnerStatus).toHaveBeenCalledWith('online');
    });

    mockSetRunnerStatus.mockClear();
    captureHandlers()['runner:status']({ threadId: '', data: { status: 'offline' } });
    await waitFor(() => {
      expect(mockSetRunnerStatus).toHaveBeenCalledWith('offline');
    });
  });

  test('command and pty events route to terminal store', async () => {
    const handlers = captureHandlers();

    handlers['command:output']({
      threadId: 't1',
      data: { commandId: 'cmd-1', data: 'hello\n' },
    });
    handlers['command:status']({
      threadId: 't1',
      data: { commandId: 'cmd-1', status: 'exited' },
    });
    handlers['pty:data']({
      threadId: 't1',
      data: { ptyId: 'pty-1', data: 'prompt$ ' },
    });
    handlers['pty:exit']({
      threadId: 't1',
      data: { ptyId: 'pty-1' },
    });

    expect(mockAppendCommandOutput).toHaveBeenCalledWith('cmd-1', 'hello\n');
    expect(mockMarkCommandExited).toHaveBeenCalledWith('cmd-1');
    expect(mockEmitPtyData).toHaveBeenCalledWith('pty-1', 'prompt$ ');
    expect(mockRemoveTab).toHaveBeenCalledWith('pty-1');
  });

  test('thread:comment_deleted without an id reloads the thread', async () => {
    const resync = vi.fn();
    useThreadStore.setState({
      activeThread: buildThreadWithMessages(),
      resyncThread: resync,
    });

    captureHandlers()['thread:comment_deleted']({ threadId: 't1', data: {} });
    expect(resync).toHaveBeenCalledWith('t1');
  });

  test('test and browser-session events delegate to dispatch helpers', async () => {
    const handlers = captureHandlers();

    handlers['test:output']({ threadId: 't1', data: { line: 'ok' } });
    dispatchRealtimeEvent('browser-session:frame', '', { frame: 1 });

    expect(mockDispatchTestEvent).toHaveBeenCalledWith('test:output', { line: 'ok' });
    expect(mockDispatchBrowserSessionEvent).toHaveBeenCalledWith('browser-session:frame', {
      frame: 1,
    });
  });

  test('browser-session events have no Socket.IO handler (browser.v1 only)', () => {
    const handlers = captureHandlers();
    expect(Object.keys(handlers).filter((type) => type.startsWith('browser-session:'))).toEqual([]);
  });

  test('clone:progress dispatches a window CustomEvent', async () => {
    const listener = vi.fn();
    window.addEventListener('clone:progress', listener);

    captureHandlers()['clone:progress']({
      threadId: 't1',
      data: { pct: 50 },
    });

    expect(listener).toHaveBeenCalled();
    window.removeEventListener('clone:progress', listener);
  });

  test('git:workflow_progress starts commit progress on started status', async () => {
    captureHandlers()['git:workflow_progress']({
      threadId: 't1',
      data: {
        status: 'started',
        title: 'Committing',
        action: 'commit',
        workflowId: 'wf-1',
        steps: [{ id: 'stage', label: 'Stage', status: 'running' }],
      },
    });

    await waitFor(() => {
      expect(mockStartCommit).toHaveBeenCalledWith(
        't1',
        'Committing',
        [{ id: 'stage', label: 'Stage', status: 'running' }],
        'commit',
        'wf-1',
      );
    });
  });

  test('git:workflow_progress shows hook failure toast on step_update', async () => {
    captureHandlers()['git:workflow_progress']({
      threadId: 't1',
      data: {
        status: 'step_update',
        steps: [{ id: 'hooks', status: 'failed', error: 'lint failed badly' }],
      },
    });

    await waitFor(() => {
      expect(mockToastError).toHaveBeenCalledWith(
        'Pre-commit hook failed',
        expect.objectContaining({ description: 'lint failed badly' }),
      );
    });
  });

  test('pty:env_activated shows success toast with activation lines', () => {
    captureHandlers()['pty:env_activated']({
      threadId: 't1',
      data: {
        activations: [
          { kind: 'venv', detail: 'python3.12' },
          { kind: 'nvm', detail: 'node 20' },
        ],
      },
    });

    expect(mockToastSuccess).toHaveBeenCalledWith('Activated environment', {
      description: 'venv: python3.12\nnvm: node 20',
    });
  });

  test('pty:error sets tab error and shows toast', () => {
    captureHandlers()['pty:error']({
      threadId: 't1',
      data: { ptyId: 'pty-1', error: 'spawn failed' },
    });

    expect(mockSetTabError).toHaveBeenCalledWith('pty-1', 'spawn failed');
    expect(mockToastError).toHaveBeenCalledWith('spawn failed');
  });

  test('git:workflow_progress completes push workflow and reads its checkout again', async () => {
    vi.useFakeTimers();
    captureHandlers()['git:workflow_progress']({
      threadId: 't1',
      data: {
        status: 'completed',
        action: 'push',
        steps: [{ id: 'push', status: 'done' }],
      },
    });

    await waitFor(() => {
      expect(mockReplaceSteps).toHaveBeenCalled();
      expect(mockToastSuccess).toHaveBeenCalledWith('Pushed successfully');
    });
    expect(mockGitWorkflowEnded.mock.calls).toEqual([['t1']]);

    vi.advanceTimersByTime(1500);
    expect(mockFinishCommit).toHaveBeenCalledWith('t1', undefined, 'push');
    vi.useRealTimers();
  });

  test('git:workflow_progress restart cancels the previous workflow close timer', async () => {
    vi.useFakeTimers();
    const handler = captureHandlers()['git:workflow_progress'];
    handler({
      threadId: 't1',
      data: { status: 'completed', action: 'commit', workflowId: 'wf-1', steps: [] },
    });
    await waitFor(() => expect(mockReplaceSteps).toHaveBeenCalled());

    handler({
      threadId: 't1',
      data: { status: 'started', title: 'Again', action: 'commit', workflowId: 'wf-2', steps: [] },
    });
    await waitFor(() => expect(mockStartCommit).toHaveBeenCalled());

    vi.advanceTimersByTime(1500);
    expect(mockFinishCommit).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  test('git:workflow_progress records failed workflow state', async () => {
    captureHandlers()['git:workflow_progress']({
      threadId: 't1',
      data: {
        status: 'failed',
        title: 'Push failed',
        action: 'push',
        steps: [{ id: 'push', status: 'failed' }],
      },
    });

    await waitFor(() => {
      expect(mockSetFailedWorkflow).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Push failed', action: 'push' }),
      );
      expect(mockFinishCommit).toHaveBeenCalledWith('t1', undefined, 'push');
    });
  });

  test('git:workflow_progress takes a new run’s setup failure during the previous run’s close delay', async () => {
    vi.useFakeTimers();
    try {
      // Run A completes: its entry stays on screen for the close delay.
      captureHandlers()['git:workflow_progress']({
        threadId: 't1',
        data: { status: 'completed', action: 'push', workflowId: 'wf-a', steps: [] },
      });
      await waitFor(() => expect(mockReplaceSteps).toHaveBeenCalled());
      mockActiveCommits.t1 = { workflowId: 'wf-a' };

      // Run B fails during setup: `failed` without `started`.
      captureHandlers()['git:workflow_progress']({
        threadId: 't1',
        data: {
          status: 'failed',
          title: 'Commit failed',
          action: 'commit',
          workflowId: 'wf-b',
          steps: [],
        },
      });
      await waitFor(() =>
        expect(mockSetFailedWorkflow).toHaveBeenCalledWith(
          expect.objectContaining({ title: 'Commit failed' }),
        ),
      );
      // A's entry is ended at once rather than by its delayed close.
      expect(mockFinishCommit).toHaveBeenCalledWith('t1', 'wf-a');
      vi.advanceTimersByTime(5000);
      expect(mockFinishCommit).not.toHaveBeenCalledWith('t1', 'wf-a', 'push');
    } finally {
      delete mockActiveCommits.t1;
      vi.useRealTimers();
    }
  });

  test('git:workflow_progress ignores a terminal event of an earlier run', async () => {
    mockActiveCommits.t1 = { workflowId: 'wf-2' };
    try {
      captureHandlers()['git:workflow_progress']({
        threadId: 't1',
        data: {
          status: 'failed',
          title: 'Push failed',
          action: 'push',
          workflowId: 'wf-1',
          steps: [{ id: 'push', status: 'failed' }],
        },
      });
      // Let the dynamic store import settle, then check nothing was touched.
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(mockSetFailedWorkflow).not.toHaveBeenCalled();
      expect(mockReplaceSteps).not.toHaveBeenCalled();
      expect(mockFinishCommit).not.toHaveBeenCalled();
    } finally {
      delete mockActiveCommits.t1;
    }
  });

  test('agent:result dispatches desktop notification when tab is hidden', async () => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: Object.assign(function NotificationMock() {}, { permission: 'granted' }),
    });

    useThreadStore.setState(
      withThreadIndex({
        activeThread: buildThreadWithMessages({ title: 'Fix bug', branch: 'feat/x' }),
        threadsById: { t1: buildThread({ title: 'Fix bug', branch: 'feat/x' }) },
      }),
    );

    captureHandlers()['agent:result']({
      threadId: 't1',
      data: { status: 'completed', cost: 0.01, duration: 2 },
    });

    await waitFor(() => {
      expect(mockShowAgentNotification).toHaveBeenCalledWith(
        expect.stringContaining('Fix bug'),
        'Agent finished',
        expect.objectContaining({
          tag: 'agent-result-t1',
          // A click opens the grid view, never the single thread view.
          url: expect.stringMatching(/\/threads\?thread=t1$/),
        }),
      );
    });
  });

  test('unregisterSocketIOHandlers detaches captured handlers', () => {
    const { socket, onCalls, offCalls } = buildRecordingSocket();
    registerSocketIOHandlers(socket);
    expect(onCalls.length).toBeGreaterThan(0);

    unregisterSocketIOHandlers(socket);
    expect(offCalls.length).toBeGreaterThan(0);
  });
});
