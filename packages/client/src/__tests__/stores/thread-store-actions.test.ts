import { describe, test, expect, vi, beforeEach, mock } from 'bun:test';

import type { AgentModel, Message, MessageRole, PermissionMode } from '@funny/shared';
import { mocked } from '@funny/test-kit';
import { okAsync, errAsync, ResultAsync } from 'neverthrow';

import { useGridThreadOpener } from '@/components/live-columns/grid-thread-opener';
import { GRID_CELLS_KEY, getGridCells } from '@/lib/grid-storage';
import { THREAD_MESSAGE_PAGE_SIZE } from '@/lib/thread-message-page';

import { deferred } from '../helpers/data-layer-harness';
import { seedThreads } from '../helpers/seed-thread-state';

const {
  mockSendMessage,
  mockStopThread,
  mockApproveTool,
  mockSearchThreadContent,
  mockGetThread,
  mockGetThreadEvents,
  mockDeleteThread,
  mockListThreads,
  mockListScratchThreads,
  mockListSharedWithMe,
  mockLoadThreadData,
  mockIsThreadDataLoaded,
  mockIsThreadDataPrefetched,
  mockArchiveThread,
  mockRenameThread,
  mockPinThread,
  mockUpdateThreadStage,
  mockUpdateThreadPermissionMode,
  mockGetThreadMessages,
  mockCleanupThreadActor,
} = (() => ({
  mockSendMessage: vi.fn(),
  mockStopThread: vi.fn(),
  mockApproveTool: vi.fn(),
  mockSearchThreadContent: vi.fn(),
  mockGetThread: vi.fn(),
  mockGetThreadEvents: vi.fn(),
  mockDeleteThread: vi.fn(),
  mockListThreads: vi.fn(),
  mockListScratchThreads: vi.fn(),
  mockListSharedWithMe: vi.fn(),
  mockLoadThreadData: vi.fn(),
  mockIsThreadDataLoaded: vi.fn(),
  mockIsThreadDataPrefetched: vi.fn(() => false),
  mockArchiveThread: vi.fn(),
  mockRenameThread: vi.fn(),
  mockPinThread: vi.fn(),
  mockUpdateThreadStage: vi.fn(),
  mockUpdateThreadPermissionMode: vi.fn(),
  mockGetThreadMessages: vi.fn(),
  mockCleanupThreadActor: vi.fn(),
}))();

mock.module('@/lib/api/threads', () => ({
  threadsApi: {
    sendMessage: mockSendMessage,
    stopThread: mockStopThread,
    approveTool: mockApproveTool,
    searchThreadContent: mockSearchThreadContent,
    getThread: mockGetThread,
    getThreadEvents: mockGetThreadEvents,
    listThreads: mockListThreads,
    listScratchThreads: mockListScratchThreads,
    listSharedWithMe: mockListSharedWithMe,
    updateThread: vi.fn(),
    deleteThread: mockDeleteThread,
    archiveThread: mockArchiveThread,
    getThreadMessages: mockGetThreadMessages,
    renameThread: mockRenameThread,
    pinThread: mockPinThread,
    updateThreadStage: mockUpdateThreadStage,
    updateThreadPermissionMode: mockUpdateThreadPermissionMode,
  },
}));

mock.module('@/stores/store-bridge', () => ({
  expandProject: vi.fn(),
  selectProject: vi.fn(),
  getProjectPath: vi.fn(),
  registerThreadStore: vi.fn(),
}));

mock.module('@/stores/thread-machine-bridge', () => ({
  transitionThreadStatus: vi.fn().mockReturnValue('running'),
  cleanupThreadActor: mockCleanupThreadActor,
  loadThreadData: mockLoadThreadData,
  isThreadDataLoaded: mockIsThreadDataLoaded,
  isThreadDataPrefetched: mockIsThreadDataPrefetched,
  prefetchThreadData: vi.fn(),
  invalidateThreadData: vi.fn(),
  releaseThreadData: vi.fn(),
}));

const readCalls: string[] = [];
const mockMarkRead = vi.fn((id: string) => readCalls.push(`markRead:${id}`));
const mockRecordThreadOpened = vi.fn((id: string) => readCalls.push(`opened:${id}`));
mock.module('@/stores/thread-read-store', () => ({
  useThreadReadStore: { getState: () => ({ markRead: mockMarkRead }) },
  recordThreadOpened: mockRecordThreadOpened,
}));

mock.module('@/stores/ui-store', () => ({
  useUIStore: { getState: () => ({ selectProject: vi.fn() }), subscribe: vi.fn() },
}));

mock.module('@/stores/thread-ws-handlers', () => ({
  handleWSInit: vi.fn(),
  handleWSMessage: vi.fn(),
  handleWSToolCall: vi.fn(),
  handleWSToolOutput: vi.fn(),
  handleWSStatus: vi.fn(),
  handleWSStageChanged: vi.fn(),
  handleWSError: vi.fn(),
  handleWSResult: vi.fn(),
  handleWSQueueUpdate: vi.fn(),
  handleWSCompactBoundary: vi.fn(),
  handleWSContextUsage: vi.fn(),
}));

mock.module('@/stores/thread-store-internals', () => ({
  nextSelectGeneration: vi.fn().mockReturnValue(1),
  getSelectGeneration: vi.fn().mockReturnValue(1),
  getBufferedInitInfo: vi.fn(),
  setBufferedInitInfo: vi.fn(),
  getAndClearWSBuffer: vi.fn().mockReturnValue([]),
  clearWSBuffer: vi.fn(),
  getSelectingThreadId: vi.fn(),
  setSelectingThreadId: vi.fn(),
  rebuildThreadProjectIndex: vi.fn(),
  invalidateSelectThread: vi.fn(),
  setAppNavigate: vi.fn(),
  notifyThreadSelected: vi.fn(),
  setClearThreadSelection: vi.fn(),
  // URL-thread mirror: in tests the "URL thread" is the selected thread, so
  // route-driven routing behaves like the old selectedThreadId routing.
}));

// Imported after the mocks (bun's mock.module is not hoisted), so the stores
// see the mocked modules when they load.
const { readThreadIndex } = await import('@/data/threads/read');
const { getThreadsData } = await import('@/data/threads/store');
const { buildThread, buildThreadWithMessages, withThreadIndex } =
  await import('@/data/threads/testing');
const { prefetchThreadData } = await import('@/stores/thread-machine-bridge');
const { resetThreadSnapshots, retainThreadSnapshot } = await import('@/lib/thread-snapshot-reuse');
const { useThreadStore } = await import('@/stores/thread-store');
const { MAX_LOADED_MESSAGES } = await import('@/stores/thread-store-messages');
const { noteSkippedLiveMessage } = await import('@/stores/thread-live-skips');
const {
  clearWSBuffer,
  getAndClearWSBuffer,
  getSelectGeneration,
  getSelectingThreadId,
  nextSelectGeneration,
  setSelectingThreadId,
} = await import('@/stores/thread-store-internals');
const { readActiveThreadView } = await import('@/stores/thread-view');
const { handleWSCompactBoundary } = await import('@/stores/thread-ws-handlers');

const baseThread = buildThreadWithMessages({ title: 'thread' });

describe('thread store actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // A thread loaded by an earlier test would be reopened from its kept snapshot.
    resetThreadSnapshots();
    useThreadStore.setState(
      withThreadIndex({
        threadsById: {},
        threadIdsByProject: {},
        scratchThreadIds: [],
        threadTotalByProject: {},
        scratchThreadTotal: 0,
        selectedThreadId: null,
        threadDataById: {},
        activeThread: null,
        setupProgressByThread: {},
      }),
    );
  });

  describe('sendMessage', () => {
    test('returns true on success', async () => {
      mockSendMessage.mockReturnValue(okAsync({ ok: true }));

      const result = await useThreadStore.getState().sendMessage('thread-1', 'hello');

      expect(result).toBe(true);
      expect(mockSendMessage).toHaveBeenCalledWith('thread-1', 'hello', undefined, undefined);
    });

    test('returns false on failure', async () => {
      mockSendMessage.mockReturnValue(errAsync(new Error('network error')));

      const result = await useThreadStore.getState().sendMessage('thread-1', 'hello');

      expect(result).toBe(false);
      expect(mockSendMessage).toHaveBeenCalledWith('thread-1', 'hello', undefined, undefined);
    });

    test('passes options to api.sendMessage', async () => {
      mockSendMessage.mockReturnValue(okAsync({ ok: true }));

      const options = {
        model: 'sonnet',
        permissionMode: 'auto',
      } satisfies { model: AgentModel; permissionMode: PermissionMode };
      const result = await useThreadStore.getState().sendMessage('thread-2', 'build it', options);

      expect(result).toBe(true);
      expect(mockSendMessage).toHaveBeenCalledWith(
        'thread-2',
        'build it',
        { model: 'sonnet', permissionMode: 'auto' },
        undefined,
      );
    });
  });

  describe('stopThread', () => {
    test('calls api.stopThread with correct threadId', async () => {
      mockStopThread.mockReturnValue(okAsync({ ok: true }));

      await useThreadStore.getState().stopThread('thread-42');

      expect(mockStopThread).toHaveBeenCalledWith('thread-42');
    });
  });

  describe('approveTool', () => {
    test('calls api.approveTool with all params and returns true on success', async () => {
      mockApproveTool.mockReturnValue(okAsync({ ok: true }));

      const result = await useThreadStore.getState().approveTool('thread-5', 'Write', true);

      expect(result).toBe(true);
      expect(mockApproveTool).toHaveBeenCalledWith('thread-5', 'Write', true, undefined);
    });

    test('returns false on failure', async () => {
      mockApproveTool.mockReturnValue(errAsync(new Error('approval failed')));

      const result = await useThreadStore.getState().approveTool('thread-5', 'Write', false);

      expect(result).toBe(false);
    });
  });

  describe('searchThreadContent', () => {
    test('returns results on success', async () => {
      const searchResults = {
        threadIds: ['t1', 't2'],
        snippets: { t1: 'match in thread 1', t2: 'match in thread 2' },
      };
      mockSearchThreadContent.mockReturnValue(okAsync(searchResults));

      const result = await useThreadStore.getState().searchThreadContent('search query', 'proj-1');

      expect(result).toEqual(searchResults);
      expect(mockSearchThreadContent).toHaveBeenCalledWith('search query', 'proj-1');
    });

    test('returns null on failure', async () => {
      mockSearchThreadContent.mockReturnValue(errAsync(new Error('search failed')));

      const result = await useThreadStore.getState().searchThreadContent('bad query');

      expect(result).toBeNull();
      expect(mockSearchThreadContent).toHaveBeenCalledWith('bad query', undefined);
    });
  });

  describe('refreshThread (WS-disconnect resync)', () => {
    const baseThread = buildThread({ title: 'thread', status: 'running' });

    const setActiveThread = (messages: any[]) => {
      const thread = { ...baseThread, messages };
      useThreadStore.setState({
        selectedThreadId: thread.id,
        threadDataById: { [thread.id]: thread },
        activeThread: thread,
      });
    };

    beforeEach(() => {
      mockGetThreadEvents.mockReturnValue(okAsync({ events: [] }));
    });

    test('recovers messages emitted while WS was disconnected', async () => {
      const localMessages = [
        {
          id: 'm1',
          threadId: 't1',
          role: 'user',
          content: 'hi',
          timestamp: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'm2',
          threadId: 't1',
          role: 'assistant',
          content: 'hello',
          timestamp: '2026-01-01T00:00:01.000Z',
        },
      ];
      setActiveThread(localMessages);

      // Server returns the local two PLUS three messages the client missed
      // while disconnected.
      mockGetThread.mockReturnValue(
        okAsync({
          ...baseThread,
          messages: [
            ...localMessages,
            {
              id: 'm3',
              threadId: 't1',
              role: 'assistant',
              content: 'working',
              timestamp: '2026-01-01T00:00:05.000Z',
            },
            {
              id: 'm4',
              threadId: 't1',
              role: 'assistant',
              content: 'done',
              timestamp: '2026-01-01T00:00:10.000Z',
            },
            {
              id: 'm5',
              threadId: 't1',
              role: 'user',
              content: 'thx',
              timestamp: '2026-01-01T00:00:11.000Z',
            },
          ],
        }),
      );

      await useThreadStore.getState().refreshThread('t1');

      const merged = useThreadStore.getState().activeThread!.messages;
      expect(merged.map((m) => m.id)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5']);
    });

    test('preserves older paginated messages not in fresh window', async () => {
      const olderPaginated = {
        id: 'm0',
        threadId: 't1',
        role: 'user',
        content: 'older',
        timestamp: '2025-12-31T00:00:00.000Z',
      };
      const recent = {
        id: 'm1',
        threadId: 't1',
        role: 'assistant',
        content: 'recent',
        timestamp: '2026-01-01T00:00:00.000Z',
      };
      setActiveThread([olderPaginated, recent]);

      mockGetThread.mockReturnValue(
        okAsync({
          ...baseThread,
          messages: [
            recent,
            {
              id: 'm2',
              threadId: 't1',
              role: 'assistant',
              content: 'new',
              timestamp: '2026-01-01T00:00:05.000Z',
            },
          ],
        }),
      );

      await useThreadStore.getState().refreshThread('t1');

      const merged = useThreadStore.getState().activeThread!.messages;
      expect(merged.map((m) => m.id)).toEqual(['m0', 'm1', 'm2']);
    });

    test('a refetch that ends before the newest message leaves the rest to paging', async () => {
      const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
      const reply = (minute: number) => ({
        id: `m${minute}`,
        threadId: 't1',
        role: 'assistant',
        content: `reply ${minute}`,
        timestamp: at(minute),
      });
      setActiveThread([reply(0), reply(1)]);
      // Hours away: the server centers the page on the last message read. Without the
      // flag, the compactions of the missing range pile up below the last message.
      mockGetThread.mockReturnValue(
        okAsync({
          ...baseThread,
          messages: [reply(0), reply(1), reply(2)],
          hasMore: false,
          hasMoreAfter: true,
          windowStart: 0,
          total: 500,
        }),
      );
      await useThreadStore.getState().refreshThread('t1');

      const thread = useThreadStore.getState().activeThread!;
      expect(thread.hasMoreAfter).toBe(true);
      expect(thread.messages.map((m) => m.id)).toEqual(['m0', 'm1', 'm2']);
    });

    test('drops optimistic duplicates inside the fresh window', async () => {
      // Local has an optimistic user message with a random UUID; the server
      // persisted the same content under a different real ID.
      const optimistic = {
        id: 'optimistic-uuid',
        threadId: 't1',
        role: 'user',
        content: 'sent',
        timestamp: '2026-01-01T00:00:02.000Z',
      };
      setActiveThread([optimistic]);

      mockGetThread.mockReturnValue(
        okAsync({
          ...baseThread,
          messages: [
            {
              id: 'real-id',
              threadId: 't1',
              role: 'user',
              content: 'sent',
              timestamp: '2026-01-01T00:00:02.000Z',
            },
            {
              id: 'reply',
              threadId: 't1',
              role: 'assistant',
              content: 'ack',
              timestamp: '2026-01-01T00:00:03.000Z',
            },
          ],
        }),
      );

      await useThreadStore.getState().refreshThread('t1');

      const merged = useThreadStore.getState().activeThread!.messages;
      expect(merged.map((m) => m.id)).toEqual(['real-id', 'reply']);
    });

    test('drops dequeued follow-up duplicate even when local timestamp is newer', async () => {
      const realFollowUp = {
        id: 'real-follow-up',
        threadId: 't1',
        role: 'user',
        content: 'same follow-up',
        timestamp: '2026-01-01T00:00:02.000Z',
      };
      const localDequeuedCopy = {
        ...realFollowUp,
        id: 'dequeued-local-copy',
        timestamp: '2026-01-01T00:00:10.000Z',
      };
      setActiveThread([localDequeuedCopy]);

      mockGetThread.mockReturnValue(okAsync({ ...baseThread, messages: [realFollowUp] }));

      await useThreadStore.getState().refreshThread('t1');

      const merged = useThreadStore.getState().activeThread!.messages;
      expect(merged.map((m) => m.id)).toEqual(['real-follow-up']);
    });

    test('drops optimistic follow-up duplicate even when local timestamp is newer', async () => {
      // Clock-skew variant of the previous case: the optimistic bubble's
      // browser timestamp lands AFTER the fresh window's newest message, so
      // the window rule alone would keep it alongside the persisted copy.
      const realFollowUp = {
        id: 'real-follow-up',
        threadId: 't1',
        role: 'user',
        content: 'same follow-up',
        timestamp: '2026-01-01T00:00:02.000Z',
      };
      const localOptimisticCopy = {
        ...realFollowUp,
        id: 'optimistic-local-copy',
        timestamp: '2026-01-01T00:00:10.000Z',
      };
      setActiveThread([localOptimisticCopy]);

      mockGetThread.mockReturnValue(okAsync({ ...baseThread, messages: [realFollowUp] }));

      await useThreadStore.getState().refreshThread('t1');

      const merged = useThreadStore.getState().activeThread!.messages;
      expect(merged.map((m) => m.id)).toEqual(['real-follow-up']);
    });

    test('preserves WS message that lands between fetch and set', async () => {
      // Regression: the refresh used to capture activeThread before
      // its `await api.getThread()`, so a WS agent:message that mutated
      // activeThread during the in-flight fetch got clobbered when the
      // post-await `set()` spread the stale capture. The fix reads
      // activeThread inside `set((state) => …)`.
      const existing = {
        id: 'm1',
        threadId: 't1',
        role: 'user' as const,
        content: 'q',
        timestamp: '2026-01-01T00:00:00.000Z',
      };
      const wsMessage = {
        id: 'm2',
        threadId: 't1',
        role: 'assistant' as const,
        content: 'a',
        timestamp: '2026-01-01T00:00:01.000Z',
      };
      setActiveThread([existing]);

      // Server response races with the WS event: fetch resolves AFTER we
      // simulate the WS message landing in the payload map, but returns only
      // the pre-WS state.
      mockGetThread.mockImplementation(() => {
        useThreadStore.setState((s) => {
          const tid = s.selectedThreadId!;
          const next = { ...s.threadDataById[tid]!, messages: [existing, wsMessage] };
          return {
            threadDataById: { ...s.threadDataById, [tid]: next },
            activeThread: next,
          };
        });
        return okAsync({ ...baseThread, messages: [existing] });
      });

      await useThreadStore.getState().refreshThread('t1');

      const merged = useThreadStore.getState().activeThread!.messages;
      expect(merged.map((m) => m.id)).toEqual(['m1', 'm2']);
    });

    test('keeps locally-newer messages added after the fresh window', async () => {
      const fresh = {
        id: 'm1',
        threadId: 't1',
        role: 'assistant',
        content: 'old',
        timestamp: '2026-01-01T00:00:00.000Z',
      };
      const localNewer = {
        id: 'optimistic-new',
        threadId: 't1',
        role: 'user',
        content: 'just sent',
        timestamp: '2026-01-01T00:01:00.000Z',
      };
      setActiveThread([fresh, localNewer]);

      mockGetThread.mockReturnValue(okAsync({ ...baseThread, messages: [fresh] }));

      await useThreadStore.getState().refreshThread('t1');

      const merged = useThreadStore.getState().activeThread!.messages;
      expect(merged.map((m) => m.id)).toEqual(['m1', 'optimistic-new']);
    });

    test('recovers pending permission metadata from focus resync payload', async () => {
      setActiveThread([]);

      mockGetThread.mockReturnValue(
        okAsync({
          ...baseThread,
          status: 'waiting',
          waitingReason: 'permission',
          pendingPermission: { toolName: 'Read', toolInput: '{"file_path":"/tmp/a.ts"}' },
          messages: [],
        }),
      );

      await useThreadStore.getState().refreshThread('t1');

      const active = useThreadStore.getState().activeThread!;
      expect(active.status).toBe('waiting');
      expect(active.waitingReason).toBe('permission');
      expect(active.pendingPermission).toEqual({
        toolName: 'Read',
        toolInput: '{"file_path":"/tmp/a.ts"}',
      });
    });

    test('updates the sidebar row status when a terminal result was missed', async () => {
      const runningThread = buildThreadWithMessages({ ...baseThread, status: 'running' });
      useThreadStore.setState({
        ...seedThreads({ p1: [runningThread] }),
        selectedThreadId: 't1',
        threadDataById: { t1: runningThread },
        activeThread: runningThread,
      });

      mockGetThread.mockReturnValue(
        okAsync({
          ...runningThread,
          status: 'completed',
          completedAt: '2026-01-01T00:02:00.000Z',
          updatedAt: '2026-01-01T00:02:00.000Z',
          messages: [],
        }),
      );

      await useThreadStore.getState().refreshThread('t1');

      expect(useThreadStore.getState().activeThread?.status).toBe('completed');
      expect(readThreadIndex().threadsById.t1.status).toBe('completed');
      expect(readThreadIndex().threadsById.t1.completedAt).toBe('2026-01-01T00:02:00.000Z');
    });
  });

  describe('loadThreadsForProject', () => {
    test('bails on empty projectId so scratch threads do not leak into threadsByProject[""]', async () => {
      mockListThreads.mockClear();

      await useThreadStore.getState().loadThreadsForProject('');

      expect(mockListThreads).not.toHaveBeenCalled();
      expect(readThreadIndex().threadIdsByProject['']).toBeUndefined();
    });

    test('replaces project bucket on successful fetch', async () => {
      const threads = [{ ...baseThread, id: 't-new', title: 'New' }];
      mockListThreads.mockReturnValue(okAsync({ threads, total: 1 }));

      await useThreadStore.getState().loadThreadsForProject('p1');

      expect(readThreadIndex().threadIdsByProject.p1).toEqual(['t-new']);
      expect(readThreadIndex().threadsById['t-new'].title).toBe('New');
    });
  });

  describe('loadMoreThreads', () => {
    test('appends paginated threads without duplicating ids', async () => {
      useThreadStore.setState(
        withThreadIndex({
          ...seedThreads({ p1: [{ ...baseThread, id: 't1' }] }),
          threadTotalByProject: { p1: 2 },
        }),
      );
      mockListThreads.mockReturnValue(
        okAsync({ threads: [{ ...baseThread, id: 't2', title: 'Page 2' }], total: 2 }),
      );

      await useThreadStore.getState().loadMoreThreads('p1');

      expect(readThreadIndex().threadIdsByProject.p1).toEqual(['t1', 't2']);
    });
  });

  describe('deleteThread', () => {
    beforeEach(() => {
      mockDeleteThread.mockReturnValue(okAsync({ ok: true }));
      mockStopThread.mockReturnValue(okAsync({ ok: true }));
    });

    test('removes thread from store and clears selection', async () => {
      const payload = { ...baseThread, messages: [] };
      useThreadStore.setState(
        withThreadIndex({
          ...seedThreads({ p1: [baseThread] }),
          threadTotalByProject: { p1: 1 },
          selectedThreadId: 't1',
          activeThread: payload,
          threadDataById: { t1: payload },
        }),
      );

      const deleted = await useThreadStore.getState().deleteThread('t1', 'p1');

      expect(deleted).toBe(true);
      expect(readThreadIndex().threadsById.t1).toBeUndefined();
      expect(useThreadStore.getState().selectedThreadId).toBeNull();
      expect(useThreadStore.getState().activeThread).toBeNull();
      expect(useThreadStore.getState().threadDataById.t1).toBeUndefined();
      expect(mockDeleteThread).toHaveBeenCalledWith('t1', { deleteBranch: false });
    });

    test('resolves false and keeps the thread when the server refuses', async () => {
      mockDeleteThread.mockReturnValue(errAsync({ type: 'INTERNAL' as const, message: 'boom' }));
      useThreadStore.setState(
        withThreadIndex({
          ...seedThreads({ p1: [baseThread] }),
          threadTotalByProject: { p1: 1 },
        }),
      );

      const deleted = await useThreadStore.getState().deleteThread('t1', 'p1');

      expect(deleted).toBe(false);
      expect(readThreadIndex().threadsById.t1).toBeDefined();
    });

    test('stops running threads before delete', async () => {
      useThreadStore.setState(
        withThreadIndex({
          ...seedThreads({ p1: [{ ...baseThread, status: 'running' }] }),
          threadTotalByProject: { p1: 1 },
        }),
      );

      await useThreadStore.getState().deleteThread('t1', 'p1');

      expect(mockStopThread).toHaveBeenCalledWith('t1');
      expect(mockDeleteThread).toHaveBeenCalledWith('t1', { deleteBranch: false });
    });
  });

  describe('deleteScratchThread', () => {
    beforeEach(() => {
      mockDeleteThread.mockReturnValue(okAsync({ ok: true }));
      mockStopThread.mockReturnValue(okAsync({ ok: true }));
    });

    test('removes scratch thread from scratch bucket', async () => {
      const scratch = {
        ...baseThread,
        id: 's1',
        projectId: '',
        isScratch: true,
      };
      useThreadStore.setState(
        withThreadIndex({
          threadsById: { s1: scratch },
          scratchThreadIds: ['s1'],
          scratchThreadTotal: 1,
          threadIdsByProject: {},
          threadTotalByProject: {},
        }),
      );

      await useThreadStore.getState().deleteScratchThread('s1');

      expect(readThreadIndex().threadsById.s1).toBeUndefined();
      expect(readThreadIndex().scratchThreadIds).toEqual([]);
      expect(readThreadIndex().scratchThreadTotal).toBe(0);
      expect(mockDeleteThread).toHaveBeenCalledWith('s1', { deleteBranch: false });
    });
  });

  describe('selectThread', () => {
    beforeEach(() => {
      mockIsThreadDataLoaded.mockReturnValue(false);
      mockLoadThreadData.mockResolvedValue({
        thread: { ...baseThread, messages: [] },
        events: [],
      });
    });

    test('clears selection when passed null', async () => {
      useThreadStore.setState({
        selectedThreadId: 't1',
        activeThread: { ...baseThread, messages: [] },
        threadDataById: { t1: { ...baseThread, messages: [] } },
      });

      await useThreadStore.getState().selectThread(null);

      expect(useThreadStore.getState().selectedThreadId).toBeNull();
      expect(useThreadStore.getState().activeThread).toBeNull();
      expect(mockLoadThreadData).not.toHaveBeenCalled();
    });

    test('hydrates thread payload on successful select', async () => {
      useThreadStore.setState(
        withThreadIndex({
          ...seedThreads({ p1: [baseThread] }),
          threadTotalByProject: { p1: 1 },
        }),
      );

      await useThreadStore.getState().selectThread('t1');

      expect(mockLoadThreadData).toHaveBeenCalledWith('t1');
      expect(useThreadStore.getState().selectedThreadId).toBe('t1');
      expect(useThreadStore.getState().threadDataById.t1).toBeDefined();
      expect(useThreadStore.getState().activeThread?.id).toBe('t1');
    });

    // Regression (openspec thread-recap): the recap's `since` is the read
    // marker as the owner left it, so the open is recorded before the
    // thread is marked read.
    test('records the open, with its newest activity, before marking the thread read', async () => {
      readCalls.length = 0;
      mockLoadThreadData.mockResolvedValue({
        thread: {
          ...baseThread,
          completedAt: '2026-01-01T00:02:00.000Z',
          messages: [
            { id: 'm1', role: 'assistant', content: 'hi', timestamp: '2026-01-01T00:01:00.000Z' },
          ],
        },
        events: [],
      });
      useThreadStore.setState(withThreadIndex(seedThreads({ p1: [baseThread] })));

      await useThreadStore.getState().selectThread('t1');

      expect(mockRecordThreadOpened).toHaveBeenCalledWith('t1', {
        createdAt: baseThread.createdAt,
        newestMessageId: 'm1',
        newestActivityAt: '2026-01-01T00:01:00.000Z',
      });
      expect(readCalls).toEqual(['opened:t1', 'markRead:t1']);
    });

    // Regression: a thread stopped while not open gets its row's `completedAt`
    // from the browser clock when `agent:status` arrives, later than the
    // server's. Marking it read with the server's time left the unread blue
    // dot on (it hid the stopped dot) until the page was reloaded.
    test('marks the thread read up to the later of its row and its detail completedAt', async () => {
      mockMarkRead.mockClear();
      const rowCompletedAt = '2026-01-01T00:02:00.500Z';
      mockLoadThreadData.mockResolvedValue({
        thread: { ...baseThread, status: 'stopped', completedAt: '2026-01-01T00:02:00.000Z' },
        events: [],
      });
      useThreadStore.setState(
        withThreadIndex(
          seedThreads({ p1: [{ ...baseThread, status: 'stopped', completedAt: rowCompletedAt }] }),
        ),
      );

      await useThreadStore.getState().selectThread('t1');

      expect(mockMarkRead).toHaveBeenCalledWith('t1', rowCompletedAt);
    });

    test('clears selection when hydration fails', async () => {
      mockLoadThreadData.mockRejectedValueOnce(new Error('network'));
      useThreadStore.setState({
        ...seedThreads({ p1: [baseThread] }),
      });

      await useThreadStore.getState().selectThread('t1');

      expect(useThreadStore.getState().selectedThreadId).toBeNull();
      expect(useThreadStore.getState().activeThread).toBeNull();
    });

    test('A → B → A keeps events buffered for the newer A load (#225)', async () => {
      // Stateful stand-ins for the select generation, in-flight id and WS buffer.
      let generation = 0;
      let selecting: string | null = null;
      const buffers = new Map<string, Array<{ type: string; data: any }>>();
      mocked(nextSelectGeneration).mockImplementation(() => ++generation);
      mocked(getSelectGeneration).mockImplementation(() => generation);
      mocked(getSelectingThreadId).mockImplementation(() => selecting);
      mocked(setSelectingThreadId).mockImplementation((id: string | null) => {
        selecting = id;
      });
      mocked(clearWSBuffer).mockImplementation((id: string) => {
        buffers.delete(id);
      });
      mocked(getAndClearWSBuffer).mockImplementation((id: string) => {
        const events = buffers.get(id);
        buffers.delete(id);
        return events;
      });

      try {
        const tB = { ...baseThread, id: 't2' };
        useThreadStore.setState({
          ...seedThreads({ p1: [baseThread, tB] }),
        });

        const firstA = deferred<any>();
        const loadB = deferred<any>();
        const secondA = deferred<any>();
        mockLoadThreadData
          .mockReturnValueOnce(firstA.promise)
          .mockReturnValueOnce(loadB.promise)
          .mockReturnValueOnce(secondA.promise);

        const store = useThreadStore.getState();
        const pFirstA = store.selectThread('t1');
        const pB = store.selectThread('t2');
        const pSecondA = store.selectThread('t1');

        // A compact_boundary arrives while the second A load is in flight.
        const boundary = { trigger: 'auto', preTokens: 1234, timestamp: 'now' };
        buffers.set('t1', [{ type: 'compact_boundary', data: boundary }]);

        // The first (stale) A load settles first and must not wipe the buffer.
        firstA.resolve({ thread: { ...baseThread, messages: [] }, events: [] });
        await pFirstA;
        expect(buffers.get('t1')).toHaveLength(1);

        loadB.resolve({ thread: { ...tB, messages: [] }, events: [] });
        await pB;
        secondA.resolve({ thread: { ...baseThread, messages: [] }, events: [] });
        await pSecondA;

        expect(handleWSCompactBoundary).toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          't1',
          boundary,
        );
        expect(useThreadStore.getState().activeThread?.id).toBe('t1');
      } finally {
        mocked(nextSelectGeneration).mockReset().mockReturnValue(1);
        mocked(getSelectGeneration).mockReset().mockReturnValue(1);
        mocked(getSelectingThreadId).mockReset();
        mocked(setSelectingThreadId).mockReset();
        mocked(clearWSBuffer).mockReset();
        mocked(getAndClearWSBuffer).mockReset().mockReturnValue([]);
      }
    });
  });

  describe('loadScratchThreads', () => {
    test('replaces scratch bucket on successful fetch', async () => {
      const scratch = {
        ...baseThread,
        id: 's1',
        projectId: '',
        isScratch: true,
        title: 'Scratch idea',
      };
      mockListScratchThreads.mockReturnValue(okAsync({ threads: [scratch], total: 1 }));

      await useThreadStore.getState().loadScratchThreads();

      expect(readThreadIndex().scratchThreadIds).toEqual(['s1']);
      expect(readThreadIndex().threadsById.s1.title).toBe('Scratch idea');
    });
  });

  describe('loadSharedThreads', () => {
    test('replaces the shared bucket on successful fetch', async () => {
      const shared = { ...baseThread, id: 'sh1', title: 'Shared prueba' };
      mockListSharedWithMe.mockReturnValue(okAsync({ threads: [shared] }));

      await useThreadStore.getState().loadSharedThreads();

      expect(readThreadIndex().sharedThreadIds).toEqual(['sh1']);
      expect(readThreadIndex().threadsById.sh1.title).toBe('Shared prueba');
    });

    test('handleShareRevoked drops the thread from the shared bucket', async () => {
      const shared = { ...baseThread, id: 'sh1', title: 'Shared prueba' };
      mockListSharedWithMe.mockReturnValue(okAsync({ threads: [shared] }));
      await useThreadStore.getState().loadSharedThreads();
      expect(readThreadIndex().sharedThreadIds).toEqual(['sh1']);

      useThreadStore.getState().handleShareRevoked('sh1');

      expect(readThreadIndex().sharedThreadIds).toEqual([]);
      expect(readThreadIndex().threadsById.sh1).toBeUndefined();
    });
  });

  describe('addScratchThread', () => {
    test('prepends scratch thread to scratch bucket', () => {
      const existing = {
        ...baseThread,
        id: 's0',
        projectId: '',
        isScratch: true,
      };
      const incoming = {
        ...baseThread,
        id: 's1',
        projectId: '',
        isScratch: true,
        title: 'New scratch',
      };
      useThreadStore.setState(
        withThreadIndex({
          threadsById: { s0: existing },
          scratchThreadIds: ['s0'],
          scratchThreadTotal: 1,
          threadIdsByProject: {},
          threadTotalByProject: {},
        }),
      );

      useThreadStore.getState().addScratchThread(incoming);

      expect(readThreadIndex().scratchThreadIds).toEqual(['s1', 's0']);
      expect(readThreadIndex().threadsById.s1.title).toBe('New scratch');
    });
  });

  describe('archiveThread', () => {
    test('optimistically archives and keeps archived on success', async () => {
      useThreadStore.setState({
        ...seedThreads({ p1: [baseThread] }),
      });
      mockArchiveThread.mockReturnValue(okAsync({ ok: true }));

      await useThreadStore.getState().archiveThread('t1', 'p1');

      expect(readThreadIndex().threadsById.t1.archived).toBe(true);
      expect(mockArchiveThread).toHaveBeenCalledWith('t1', true);
    });

    test('rolls back archived flag when api fails', async () => {
      useThreadStore.setState({
        ...seedThreads({ p1: [baseThread] }),
      });
      mockArchiveThread.mockReturnValue(errAsync(new Error('nope')));

      await useThreadStore.getState().archiveThread('t1', 'p1');

      expect(readThreadIndex().threadsById.t1.archived).not.toBe(true);
    });
  });

  describe('renameThread', () => {
    test('updates title optimistically and keeps it on success', async () => {
      useThreadStore.setState({
        ...seedThreads({ p1: [baseThread] }),
      });
      mockRenameThread.mockReturnValue(okAsync({ ok: true }));

      await useThreadStore.getState().renameThread('t1', 'p1', 'Renamed');

      expect(readThreadIndex().threadsById.t1.title).toBe('Renamed');
    });

    test('rolls back title when api fails', async () => {
      useThreadStore.setState({
        ...seedThreads({ p1: [baseThread] }),
      });
      mockRenameThread.mockReturnValue(errAsync(new Error('nope')));

      await useThreadStore.getState().renameThread('t1', 'p1', 'Renamed');

      expect(readThreadIndex().threadsById.t1.title).toBe('thread');
    });
  });

  describe('pinThread', () => {
    test('pins thread optimistically', async () => {
      useThreadStore.setState({
        ...seedThreads({ p1: [baseThread] }),
      });
      mockPinThread.mockReturnValue(okAsync({ ok: true }));

      await useThreadStore.getState().pinThread('t1', 'p1', true);

      expect(readThreadIndex().threadsById.t1.pinned).toBe(true);
    });

    test('rolls back pin when api fails', async () => {
      useThreadStore.setState({
        ...seedThreads({ p1: [{ ...baseThread, pinned: false }] }),
      });
      mockPinThread.mockReturnValue(errAsync(new Error('nope')));

      await useThreadStore.getState().pinThread('t1', 'p1', true);

      expect(readThreadIndex().threadsById.t1.pinned).toBe(false);
    });
  });

  describe('unarchiveThread', () => {
    test('unarchives and updates stage on success', async () => {
      useThreadStore.setState({
        ...seedThreads({ p1: [{ ...baseThread, archived: true, stage: 'backlog' }] }),
      });
      mockArchiveThread.mockReturnValue(okAsync({ ok: true }));
      mockUpdateThreadStage.mockReturnValue(okAsync({ ok: true }));

      await useThreadStore.getState().unarchiveThread('t1', 'p1', 'planning');

      expect(readThreadIndex().threadsById.t1.archived).toBe(false);
      expect(readThreadIndex().threadsById.t1.stage).toBe('planning');
    });

    test('rolls back when archive api fails', async () => {
      useThreadStore.setState({
        ...seedThreads({ p1: [{ ...baseThread, archived: true, stage: 'backlog' }] }),
      });
      mockArchiveThread.mockReturnValue(errAsync(new Error('fail')));

      await useThreadStore.getState().unarchiveThread('t1', 'p1', 'planning');

      expect(readThreadIndex().threadsById.t1.archived).toBe(true);
    });
  });

  describe('updateThreadStage', () => {
    test('updates stage optimistically and keeps it on success', async () => {
      useThreadStore.setState({
        ...seedThreads({ p1: [baseThread] }),
      });
      mockUpdateThreadStage.mockReturnValue(okAsync({ ok: true }));

      await useThreadStore.getState().updateThreadStage('t1', 'p1', 'in_progress');

      expect(readThreadIndex().threadsById.t1.stage).toBe('in_progress');
    });

    test('rolls back stage when api fails', async () => {
      useThreadStore.setState({
        ...seedThreads({ p1: [{ ...baseThread, stage: 'backlog' }] }),
      });
      mockUpdateThreadStage.mockReturnValue(errAsync(new Error('fail')));

      await useThreadStore.getState().updateThreadStage('t1', 'p1', 'in_progress');

      expect(readThreadIndex().threadsById.t1.stage).toBe('backlog');
    });

    test('moving an idle thread to In Progress starts it instead of only patching the stage', async () => {
      useThreadStore.setState({
        ...seedThreads({
          p1: [
            {
              ...baseThread,
              status: 'idle',
              stage: 'backlog',
              initialPrompt: 'do the thing',
              model: 'sonnet',
              permissionMode: 'autoEdit',
            },
          ],
        }),
      });
      mockSendMessage.mockReturnValue(okAsync({ ok: true }));
      mockUpdateThreadStage.mockClear();

      await useThreadStore.getState().updateThreadStage('t1', 'p1', 'in_progress');

      expect(mockSendMessage).toHaveBeenCalledWith(
        't1',
        'do the thing',
        expect.objectContaining({ model: 'sonnet', permissionMode: 'autoEdit' }),
      );
      expect(mockUpdateThreadStage).not.toHaveBeenCalled();
    });
  });

  describe('updateThreadPermissionMode', () => {
    test('updates the cached thread immediately and persists the selection', async () => {
      useThreadStore.setState({
        ...seedThreads({ p1: [{ ...baseThread, permissionMode: 'ask' }] }),
      });
      mockUpdateThreadPermissionMode.mockReturnValue(okAsync({ ok: true }));

      const result = await useThreadStore.getState().updateThreadPermissionMode('t1', 'plan');

      expect(result).toBe(true);
      expect(mockUpdateThreadPermissionMode).toHaveBeenCalledWith('t1', 'plan');
      expect(readThreadIndex().threadsById.t1.permissionMode).toBe('plan');
    });

    test('restores the previous mode if the persistence request fails', async () => {
      useThreadStore.setState({
        ...seedThreads({ p1: [{ ...baseThread, permissionMode: 'ask' }] }),
      });
      mockUpdateThreadPermissionMode.mockReturnValue(errAsync(new Error('network error')));

      const result = await useThreadStore.getState().updateThreadPermissionMode('t1', 'plan');

      expect(result).toBe(false);
      expect(readThreadIndex().threadsById.t1.permissionMode).toBe('ask');
    });
  });

  describe('loadMoreThreads', () => {
    test('appends additional threads to project bucket', async () => {
      useThreadStore.setState({
        ...seedThreads({ p1: [baseThread] }),
      });
      const t2 = { ...baseThread, id: 't2', title: 'second' };
      mockListThreads.mockReturnValue(okAsync({ threads: [t2], total: 2 }));

      await useThreadStore.getState().loadMoreThreads('p1');

      expect(readThreadIndex().threadIdsByProject.p1).toEqual(['t1', 't2']);
      expect(mockListThreads).toHaveBeenCalledWith('p1', false, 50, 1);
    });
  });

  describe('deleteThread', () => {
    test('stops running thread, removes from store, and clears selection', async () => {
      const running = { ...baseThread, status: 'running' as const };
      useThreadStore.setState({
        ...seedThreads({ p1: [running] }),
        selectedThreadId: 't1',
        activeThread: running,
        threadDataById: { t1: running },
      });
      mockStopThread.mockReturnValue(okAsync({ ok: true }));

      await useThreadStore.getState().deleteThread('t1', 'p1');

      expect(mockStopThread).toHaveBeenCalledWith('t1');
      expect(mockCleanupThreadActor).toHaveBeenCalledWith('t1');
      expect(readThreadIndex().threadsById.t1).toBeUndefined();
      expect(useThreadStore.getState().selectedThreadId).toBeNull();
      expect(mockDeleteThread).toHaveBeenCalledWith('t1', { deleteBranch: false });
    });
  });

  describe('deleteScratchThread', () => {
    test('removes scratch thread from scratch bucket', async () => {
      const scratch = {
        ...baseThread,
        id: 's1',
        projectId: '',
        isScratch: true,
        status: 'idle' as const,
      };
      useThreadStore.setState(
        withThreadIndex({
          threadsById: { s1: scratch },
          scratchThreadIds: ['s1'],
          scratchThreadTotal: 1,
          threadIdsByProject: {},
          threadTotalByProject: {},
          threadDataById: { s1: scratch },
        }),
      );

      await useThreadStore.getState().deleteScratchThread('s1');

      expect(readThreadIndex().scratchThreadIds).toEqual([]);
      expect(readThreadIndex().threadsById.s1).toBeUndefined();
    });
  });

  describe('appendOptimisticMessage', () => {
    test('appends user message and transitions status on hydrated thread', () => {
      const idle = { ...baseThread, status: 'idle' as const, messages: [] };
      useThreadStore.setState({
        ...seedThreads({ p1: [idle] }),
        selectedThreadId: 't1',
        activeThread: idle,
        threadDataById: { t1: idle },
      });

      useThreadStore.getState().appendOptimisticMessage('t1', 'hello world');

      const payload = useThreadStore.getState().threadDataById.t1;
      expect(payload.messages).toHaveLength(1);
      expect(payload.messages[0].content).toBe('hello world');
      // The optimistic id prefix is what lets merge/pagination reconcile the
      // bubble with its persisted copy — see loadNewerMessages tests.
      expect(payload.messages[0].id.startsWith('optimistic-')).toBe(true);
      expect(payload.status).toBe('running');
      expect(readThreadIndex().threadsById.t1.status).toBe('running');
    });

    test('replaces existing draft user message on idle thread', () => {
      const draft = {
        id: 'draft-1',
        threadId: 't1',
        role: 'user' as const,
        content: 'old draft',
        timestamp: '2026-01-01T00:00:00.000Z',
      };
      const idle = { ...baseThread, status: 'idle' as const, messages: [draft] };
      useThreadStore.setState({
        ...seedThreads({ p1: [idle] }),
        threadDataById: { t1: idle },
      });

      useThreadStore.getState().appendOptimisticMessage('t1', 'final prompt');

      const msgs = useThreadStore.getState().threadDataById.t1.messages;
      expect(msgs).toHaveLength(1);
      expect(msgs[0].content).toBe('final prompt');
    });

    test('appends to a fork (idle, but carrying its conversation) instead of replacing its first question', () => {
      const msg = (id: string, role: MessageRole, content: string, minute: number) => ({
        id,
        threadId: 't1',
        role,
        content,
        timestamp: `2026-01-01T00:0${minute}:00.000Z`,
      });
      const history = [
        msg('u1', 'user', 'first question', 1),
        msg('a1', 'assistant', 'first answer', 2),
        msg('u2', 'user', 'second question', 3),
        msg('a2', 'assistant', 'second answer', 4),
      ];
      const fork = {
        ...baseThread,
        status: 'idle' as const,
        source: 'fork' as const,
        messages: history,
      };
      useThreadStore.setState({
        ...seedThreads({ p1: [fork] }),
        threadDataById: { t1: fork },
      });

      useThreadStore.getState().appendOptimisticMessage('t1', 'follow-up in the fork');

      const payload = useThreadStore.getState().threadDataById.t1;
      expect(payload.messages.map((m) => m.content)).toEqual([
        'first question',
        'first answer',
        'second question',
        'second answer',
        'follow-up in the fork',
      ]);
      expect(payload.lastUserMessage?.content).toBe('follow-up in the fork');
    });
  });

  describe('handleWSWorktreeSetup', () => {
    test('a finished step that runs again is a new attempt', () => {
      const step = (status: 'running' | 'completed' | 'failed') =>
        useThreadStore
          .getState()
          .handleWSWorktreeSetup('t1', { step: 'clone', label: 'Clone', status });
      const stored = () => useThreadStore.getState().setupProgressByThread.t1[0];

      step('running');
      step('failed');
      expect(stored().completedAt).toBeTypeOf('number');

      step('running'); // the setup is retried
      expect(stored()).toMatchObject({ status: 'running', completedAt: undefined });
      expect(stored().startedAt).toBeTypeOf('number');

      step('completed');
      expect(stored().completedAt).toBeTypeOf('number');
    });
  });

  describe('revertOptimisticRun', () => {
    const waiting = {
      ...baseThread,
      status: 'waiting' as const,
      waitingReason: 'permission' as const,
      pendingPermission: { toolName: 'Bash' },
      messages: [],
    };
    const seedWaiting = () =>
      useThreadStore.setState({
        ...seedThreads({ p1: [waiting] }),
        threadDataById: { t1: waiting },
      });

    test('a send that started nothing puts the thread back as it was', () => {
      seedWaiting();
      useThreadStore.getState().appendOptimisticMessage('t1', 'Approved: Bash');
      expect(readThreadIndex().threadsById.t1.status).toBe('running');

      useThreadStore.getState().revertOptimisticRun('t1');

      const payload = useThreadStore.getState().threadDataById.t1;
      expect(readThreadIndex().threadsById.t1.status).toBe('waiting');
      expect(payload.status).toBe('waiting');
      expect(payload.waitingReason).toBe('permission');
      expect(payload.pendingPermission).toEqual({ toolName: 'Bash' });
    });

    test('does nothing once the server has reported the thread’s status', async () => {
      const { settlePreSendState } = await import('@/stores/optimistic-run-state');
      seedWaiting();
      useThreadStore.getState().appendOptimisticMessage('t1', 'go');
      settlePreSendState('t1'); // what the status / result WS handlers do

      useThreadStore.getState().revertOptimisticRun('t1');

      expect(readThreadIndex().threadsById.t1.status).toBe('running');
    });

    test('a fetch that shows the server moved on settles it; one that still shows the old status does not', async () => {
      const { rememberPreSendState, settlePreSendStateFromFetch, takePreSendState } =
        await import('@/stores/optimistic-run-state');
      rememberPreSendState('t9', { status: 'completed' });
      settlePreSendStateFromFetch('t9', 'completed'); // may predate the send
      expect(takePreSendState('t9')).toEqual({ status: 'completed' });

      rememberPreSendState('t9', { status: 'completed' });
      settlePreSendStateFromFetch('t9', 'running'); // another tab started a run
      expect(takePreSendState('t9')).toBeUndefined();
    });

    test('does nothing without an optimistic send, and only once', async () => {
      const { settlePreSendState } = await import('@/stores/optimistic-run-state');
      seedWaiting();
      useThreadStore.getState().revertOptimisticRun('t1');
      expect(readThreadIndex().threadsById.t1.status).toBe('waiting');

      useThreadStore.getState().appendOptimisticMessage('t1', 'go');
      useThreadStore.getState().revertOptimisticRun('t1');
      useThreadStore.getState().appendOptimisticMessage('t1', 'again');
      settlePreSendState('t1'); // what the status / result WS handlers do
      useThreadStore.getState().revertOptimisticRun('t1');
      expect(readThreadIndex().threadsById.t1.status).toBe('running');
    });
  });

  describe('rollbackOptimisticMessage', () => {
    test('removes last user message from payload', () => {
      const userMsg = {
        id: 'u1',
        threadId: 't1',
        role: 'user' as const,
        content: 'oops',
        timestamp: '2026-01-01T00:00:00.000Z',
      };
      const asstMsg = {
        id: 'a1',
        threadId: 't1',
        role: 'assistant' as const,
        content: 'hi',
        timestamp: '2026-01-01T00:01:00.000Z',
      };
      const thread = {
        ...baseThread,
        status: 'running' as const,
        messages: [userMsg, asstMsg],
        lastUserMessage: userMsg,
      };
      useThreadStore.setState({
        threadDataById: { t1: thread },
      });

      useThreadStore.getState().rollbackOptimisticMessage('t1');

      expect(useThreadStore.getState().threadDataById.t1.messages).toEqual([asstMsg]);
    });
  });

  describe('clearProjectThreads', () => {
    test('clears bucket, payloads, and selection when active thread belongs to project', () => {
      useThreadStore.setState({
        ...seedThreads({ p1: [baseThread] }),
        selectedThreadId: 't1',
        activeThread: baseThread,
        threadDataById: { t1: baseThread },
      });

      useThreadStore.getState().clearProjectThreads('p1');

      expect(readThreadIndex().threadIdsByProject.p1).toBeUndefined();
      expect(useThreadStore.getState().threadDataById.t1).toBeUndefined();
      expect(useThreadStore.getState().selectedThreadId).toBeNull();
    });
  });

  describe('registerLiveThread / unregisterLiveThread', () => {
    beforeEach(() => {
      for (let i = 0; i < 3; i++) {
        useThreadStore.getState().unregisterLiveThread('t1');
      }
    });

    test('fetches and hydrates thread with events, resultInfo, and waiting state when not yet loaded', async () => {
      const fetched = {
        ...baseThread,
        title: 'Live column',
        status: 'failed' as const,
        cost: 0.42,
      };
      const turnOutcomeEvent = {
        id: 'ev-1',
        threadId: 't1',
        type: 'turn_outcome' as const,
        data: JSON.stringify({ userMessageId: 'u1', status: 'failed' }),
        createdAt: '2026-01-01T00:00:00.000Z',
      };
      mockGetThread.mockReturnValue(okAsync(fetched));
      mockGetThreadEvents.mockReturnValue(okAsync({ events: [turnOutcomeEvent] }));

      await useThreadStore.getState().registerLiveThread('t1');

      const hydrated = useThreadStore.getState().threadDataById.t1;
      expect(hydrated.title).toBe('Live column');
      expect(hydrated.threadEvents).toEqual([turnOutcomeEvent]);
      expect(hydrated.resultInfo).toEqual({
        status: 'failed',
        cost: 0.42,
        duration: 0,
        error: undefined,
      });
      useThreadStore.getState().unregisterLiveThread('t1');
    });

    test('derives waitingReason for a live column thread waiting on a ProviderError', async () => {
      const fetched = {
        ...baseThread,
        status: 'waiting' as const,
        messages: [
          {
            id: 'm1',
            threadId: 't1',
            role: 'assistant' as const,
            content: '',
            timestamp: '2026-01-01T00:00:00.000Z',
            toolCalls: [{ id: 'tc1', messageId: 'm1', name: 'ProviderError', input: '{}' }],
          },
        ],
      };
      mockGetThread.mockReturnValue(okAsync(fetched));
      mockGetThreadEvents.mockReturnValue(okAsync({ events: [] }));

      await useThreadStore.getState().registerLiveThread('t1');

      expect(useThreadStore.getState().threadDataById.t1.waitingReason).toBe('provider_error');
      useThreadStore.getState().unregisterLiveThread('t1');
    });

    test('evicts payload after unregister when not selected', async () => {
      const fetched = { ...baseThread, title: 'Live column' };
      mockGetThread.mockReturnValue(okAsync(fetched));
      mockGetThreadEvents.mockReturnValue(okAsync({ events: [] }));
      useThreadStore.setState({ selectedThreadId: null, activeThread: null });

      await useThreadStore.getState().registerLiveThread('t1');
      expect(useThreadStore.getState().threadDataById.t1).toBeDefined();

      useThreadStore.getState().unregisterLiveThread('t1');

      expect(useThreadStore.getState().threadDataById.t1).toBeUndefined();
    });

    test('a thread that answers 404 leaves the saved grid cells instead of loading forever', async () => {
      localStorage.setItem(GRID_CELLS_KEY, JSON.stringify({ '0': 't1', '1': 't2' }));
      mockGetThread.mockReturnValue(errAsync({ type: 'NOT_FOUND', message: 'Thread not found' }));
      mockGetThreadEvents.mockReturnValue(okAsync({ events: [] }));

      await useThreadStore.getState().registerLiveThread('t1');

      // Its column closes, as "Remove from grid" does: t2 moves to the first cell.
      expect(getGridCells()).toEqual({ '0': 't2' });
      useThreadStore.getState().unregisterLiveThread('t1');
      localStorage.removeItem(GRID_CELLS_KEY);
    });

    test('a thread prefetched on hover lands from its prefetch without fetching again', async () => {
      const prefetched = { ...baseThread, title: 'From hover' };
      const turnOutcomeEvent = {
        id: 'ev-1',
        threadId: 't1',
        type: 'turn_outcome' as const,
        data: JSON.stringify({ userMessageId: 'u1', status: 'failed' }),
        createdAt: '2026-01-01T00:00:00.000Z',
      };
      mockIsThreadDataPrefetched.mockReturnValueOnce(true);
      mockLoadThreadData.mockResolvedValueOnce({ thread: prefetched, events: [turnOutcomeEvent] });

      await useThreadStore.getState().registerLiveThread('t1');

      expect(mockGetThread).not.toHaveBeenCalled();
      expect(mockGetThreadEvents).not.toHaveBeenCalled();
      const hydrated = useThreadStore.getState().threadDataById.t1;
      expect(hydrated.title).toBe('From hover');
      expect(hydrated.threadEvents).toEqual([turnOutcomeEvent]);
      useThreadStore.getState().unregisterLiveThread('t1');
    });

    test('a failed prefetch falls back to fetching the thread', async () => {
      mockIsThreadDataPrefetched.mockReturnValueOnce(true);
      mockLoadThreadData.mockRejectedValueOnce(new Error('boom'));
      mockGetThread.mockReturnValue(okAsync({ ...baseThread, title: 'Fetched' }));
      mockGetThreadEvents.mockReturnValue(okAsync({ events: [] }));

      await useThreadStore.getState().registerLiveThread('t1');

      expect(mockGetThread).toHaveBeenCalledTimes(1);
      expect(useThreadStore.getState().threadDataById.t1.title).toBe('Fetched');
      useThreadStore.getState().unregisterLiveThread('t1');
    });

    test('a thread deleted while the grid is shown leaves the grid through its remover', () => {
      const remove = vi.fn();
      useGridThreadOpener.getState().setRemove(remove);

      useThreadStore.getState().handleThreadDeleted('t1');

      expect(remove).toHaveBeenCalledWith('t1');
      useGridThreadOpener.getState().setRemove(null);
    });

    test('deduplicates in-flight fetch across unmount/remount (StrictMode double-mount)', async () => {
      let resolveThread!: (value: typeof baseThread) => void;
      const pendingThread = new Promise<typeof baseThread>((resolve) => {
        resolveThread = resolve;
      });
      mockGetThread.mockImplementation(() =>
        ResultAsync.fromPromise(pendingThread, (e) => ({ type: 'INTERNAL', message: String(e) })),
      );
      mockGetThreadEvents.mockReturnValue(okAsync({ events: [] }));

      const first = useThreadStore.getState().registerLiveThread('t1');
      useThreadStore.getState().unregisterLiveThread('t1');
      const second = useThreadStore.getState().registerLiveThread('t1');

      resolveThread({ ...baseThread, title: 'Single fetch' });
      await Promise.all([first, second]);

      expect(mockGetThread).toHaveBeenCalledTimes(1);
      expect(mockGetThreadEvents).toHaveBeenCalledTimes(1);
      expect(useThreadStore.getState().threadDataById.t1?.title).toBe('Single fetch');
      useThreadStore.getState().unregisterLiveThread('t1');
    });

    test('concurrent selectThread joins an in-flight registerLiveThread without calling loadThreadData', async () => {
      let resolveThread!: (value: typeof baseThread) => void;
      const pendingThread = new Promise<typeof baseThread>((resolve) => {
        resolveThread = resolve;
      });
      mockGetThread.mockImplementation(() =>
        ResultAsync.fromPromise(pendingThread, (e) => ({ type: 'INTERNAL', message: String(e) })),
      );
      mockGetThreadEvents.mockReturnValue(okAsync({ events: [] }));

      const live = useThreadStore.getState().registerLiveThread('t1');
      const select = useThreadStore.getState().selectThread('t1');

      resolveThread({ ...baseThread, title: 'Shared load' });
      await Promise.all([live, select]);

      expect(mockGetThread).toHaveBeenCalledTimes(1);
      expect(mockGetThreadEvents).toHaveBeenCalledTimes(1);
      expect(mockLoadThreadData).not.toHaveBeenCalled();
      expect(useThreadStore.getState().selectedThreadId).toBe('t1');
      expect(useThreadStore.getState().activeThread?.title).toBe('Shared load');
      expect(useThreadStore.getState().activeThread).toBe(
        useThreadStore.getState().threadDataById.t1,
      );
      useThreadStore.getState().unregisterLiveThread('t1');
    });

    test('selectThread still lands the shared snapshot if the live column unmounts mid-flight', async () => {
      let resolveThread!: (value: typeof baseThread) => void;
      const pendingThread = new Promise<typeof baseThread>((resolve) => {
        resolveThread = resolve;
      });
      mockGetThread.mockImplementation(() =>
        ResultAsync.fromPromise(pendingThread, (e) => ({ type: 'INTERNAL', message: String(e) })),
      );
      mockGetThreadEvents.mockReturnValue(okAsync({ events: [] }));

      const live = useThreadStore.getState().registerLiveThread('t1');
      const select = useThreadStore.getState().selectThread('t1');
      useThreadStore.getState().unregisterLiveThread('t1');

      resolveThread({ ...baseThread, title: 'Selected after unmount' });
      await Promise.all([live, select]);

      expect(mockGetThread).toHaveBeenCalledTimes(1);
      expect(mockLoadThreadData).not.toHaveBeenCalled();
      expect(useThreadStore.getState().selectedThreadId).toBe('t1');
      expect(useThreadStore.getState().activeThread?.title).toBe('Selected after unmount');
    });

    test('selectThread surfaces a failed in-flight registerLiveThread without refetching', async () => {
      let resolveThread!: (
        value: ResultAsync<typeof baseThread, { type: 'NOT_FOUND'; message: string }>,
      ) => void;
      const pending = new Promise<typeof baseThread>((_resolve, reject) => {
        resolveThread = () => reject(new Error('not found'));
      });
      mockGetThread.mockImplementation(() =>
        ResultAsync.fromPromise(pending, () => ({ type: 'NOT_FOUND' as const, message: 'gone' })),
      );
      mockGetThreadEvents.mockReturnValue(okAsync({ events: [] }));

      const live = useThreadStore.getState().registerLiveThread('t1');
      const select = useThreadStore.getState().selectThread('t1');

      resolveThread(errAsync({ type: 'NOT_FOUND', message: 'gone' }));
      await Promise.all([live, select]);

      expect(mockGetThread).toHaveBeenCalledTimes(1);
      expect(mockLoadThreadData).not.toHaveBeenCalled();
      expect(useThreadStore.getState().threadLoadFailedId).toBe('t1');
      expect(useThreadStore.getState().selectedThreadId).toBeNull();
      useThreadStore.getState().unregisterLiveThread('t1');
    });

    test('registerLiveThread joining an in-flight selectThread skips redundant publish', async () => {
      const pending = deferred<{ thread: typeof baseThread; events: [] }>();
      mockIsThreadDataPrefetched.mockReturnValue(true);
      mockLoadThreadData.mockReturnValue(pending.promise);

      const select = useThreadStore.getState().selectThread('t1');
      const live = useThreadStore.getState().registerLiveThread('t1');

      pending.resolve({ thread: { ...baseThread, title: 'From select' }, events: [] });
      await Promise.all([select, live]);

      expect(mockGetThread).not.toHaveBeenCalled();
      expect(useThreadStore.getState().activeThread?.title).toBe('From select');
      expect(useThreadStore.getState().activeThread).toBe(
        useThreadStore.getState().threadDataById.t1,
      );
      useThreadStore.getState().unregisterLiveThread('t1');
    });
  });

  describe('loadOlderMessages', () => {
    test('prepends older messages and updates hasMore', async () => {
      const newest = {
        id: 'm2',
        threadId: 't1',
        role: 'assistant' as const,
        content: 'newest',
        timestamp: '2026-01-02T00:00:00.000Z',
      };
      const thread = {
        ...baseThread,
        hasMore: true,
        loadingMore: false,
        messages: [newest],
      };
      useThreadStore.setState({
        selectedThreadId: 't1',
        activeThread: thread,
        threadDataById: { t1: thread },
      });
      mockGetThreadMessages.mockReturnValue(
        okAsync({
          messages: [
            {
              id: 'm1',
              threadId: 't1',
              role: 'user',
              content: 'older',
              timestamp: '2026-01-01T00:00:00.000Z',
            },
          ],
          hasMore: false,
        }),
      );

      await useThreadStore.getState().loadOlderMessages('t1');

      const msgs = useThreadStore.getState().threadDataById.t1.messages;
      expect(msgs.map((m: { id: string }) => m.id)).toEqual(['m1', 'm2']);
      expect(useThreadStore.getState().threadDataById.t1.hasMore).toBe(false);
      expect(useThreadStore.getState().threadDataById.t1.loadingMore).toBe(false);
    });

    test('resets loadingMore when fetch fails', async () => {
      const thread = {
        ...baseThread,
        hasMore: true,
        messages: [
          {
            id: 'm1',
            threadId: 't1',
            role: 'user' as const,
            content: 'only',
            timestamp: '2026-01-01T00:00:00.000Z',
          },
        ],
      };
      useThreadStore.setState({
        selectedThreadId: 't1',
        activeThread: thread,
        threadDataById: { t1: thread },
      });
      mockGetThreadMessages.mockReturnValue(errAsync(new Error('network')));

      await useThreadStore.getState().loadOlderMessages('t1');

      expect(useThreadStore.getState().threadDataById.t1.loadingMore).toBe(false);
    });

    test('pages the named thread, not the active one (a grid column)', async () => {
      const message = (id: string, threadId: string, timestamp: string) => ({
        id,
        threadId,
        role: 'assistant' as const,
        content: id,
        timestamp,
      });
      const active = {
        ...baseThread,
        hasMore: true,
        messages: [message('a2', 't1', '2026-01-02T00:00:00.000Z')],
      };
      const column = {
        ...baseThread,
        id: 't2',
        hasMore: true,
        messages: [message('c2', 't2', '2026-01-02T00:00:00.000Z')],
      };
      useThreadStore.setState({
        selectedThreadId: 't1',
        activeThread: active,
        threadDataById: { t1: active, t2: column },
      });
      mockGetThreadMessages.mockReturnValue(
        okAsync({
          messages: [message('c1', 't2', '2026-01-01T00:00:00.000Z')],
          hasMore: false,
        }),
      );

      await useThreadStore.getState().loadOlderMessages('t2');

      expect(mockGetThreadMessages.mock.calls.at(-1)?.[0]).toBe('t2');
      const state = useThreadStore.getState();
      expect(state.threadDataById.t2.messages.map((m: { id: string }) => m.id)).toEqual([
        'c1',
        'c2',
      ]);
      expect(state.threadDataById.t2.hasMore).toBe(false);
      expect(state.threadDataById.t1.messages.map((m: { id: string }) => m.id)).toEqual(['a2']);
    });
  });

  describe('loadNewerMessages', () => {
    test('appends newer messages and updates hasMoreAfter', async () => {
      const oldest = {
        id: 'm1',
        threadId: 't1',
        role: 'assistant' as const,
        content: 'oldest',
        timestamp: '2026-01-01T00:00:00.000Z',
      };
      const thread = {
        ...baseThread,
        hasMoreAfter: true,
        loadingMore: false,
        messages: [oldest],
      };
      useThreadStore.setState({
        selectedThreadId: 't1',
        activeThread: thread,
        threadDataById: { t1: thread },
      });
      mockGetThreadMessages.mockReturnValue(
        okAsync({
          messages: [
            {
              id: 'm2',
              threadId: 't1',
              role: 'assistant',
              content: 'newer',
              timestamp: '2026-01-02T00:00:00.000Z',
            },
          ],
          hasMoreAfter: false,
        }),
      );

      await useThreadStore.getState().loadNewerMessages('t1');

      expect(mockGetThreadMessages).toHaveBeenCalledWith(
        't1',
        '2026-01-01T00:00:00.000Z',
        THREAD_MESSAGE_PAGE_SIZE,
        'after',
      );
      const payload = useThreadStore.getState().threadDataById.t1;
      expect(payload.messages.map((m: { id: string }) => m.id)).toEqual(['m1', 'm2']);
      expect(payload.hasMoreAfter).toBe(false);
      expect(payload.loadingMore).toBe(false);
    });

    test('reconciles the optimistic follow-up with its persisted copy instead of duplicating it', async () => {
      // Regression: sending a follow-up while the window still has
      // hasMoreAfter=true made the post-send bottom-pin fetch return the
      // persisted copy of the very message just appended optimistically —
      // id-only dedup let it through, rendering the user card twice until a
      // later refresh dropped the optimistic bubble.
      const previousTurn = {
        id: 'a1',
        threadId: 't1',
        role: 'assistant' as const,
        content: 'done',
        timestamp: '2026-01-01T00:00:00.000Z',
      };
      const optimistic: Message = {
        id: 'optimistic-1111',
        threadId: 't1',
        role: 'user' as const,
        content: 'follow-up',
        timestamp: '2026-01-01T00:00:02.000Z',
        model: 'gpt-5.5',
        effort: 'high',
      };
      const thread = {
        ...baseThread,
        hasMoreAfter: true,
        loadingMore: false,
        messages: [previousTurn, optimistic],
        lastUserMessage: optimistic,
      };
      useThreadStore.setState({
        selectedThreadId: 't1',
        activeThread: thread,
        threadDataById: { t1: thread },
      });
      mockGetThreadMessages.mockReturnValue(
        okAsync({
          messages: [
            {
              id: 'real-id',
              threadId: 't1',
              role: 'user',
              content: 'follow-up',
              timestamp: '2026-01-01T00:00:02.500Z',
            },
            {
              id: 'a2',
              threadId: 't1',
              role: 'assistant',
              content: 'ack',
              timestamp: '2026-01-01T00:00:03.000Z',
            },
          ],
          hasMoreAfter: false,
        }),
      );

      await useThreadStore.getState().loadNewerMessages('t1');

      const payload = useThreadStore.getState().threadDataById.t1;
      expect(payload.messages.map((m: { id: string }) => m.id)).toEqual(['a1', 'real-id', 'a2']);
      expect(
        payload.messages.filter((m: { content: string }) => m.content === 'follow-up'),
      ).toHaveLength(1);
      // The reconciled row keeps the optimistic extras (model/effort chips).
      expect(payload.messages[1].model).toBe('gpt-5.5');
      expect(payload.messages[1].effort).toBe('high');
      expect(payload.lastUserMessage?.id).toBe('real-id');
    });

    test('does not reconcile same-content history under a non-optimistic id', async () => {
      // A real (persisted) user message that happens to repeat content — e.g.
      // "continue" sent twice — must NOT be collapsed; only local echo ids
      // (optimistic-/dequeued-) are reconcilable.
      const persistedContinue = {
        id: 'u1',
        threadId: 't1',
        role: 'user' as const,
        content: 'continue',
        timestamp: '2026-01-01T00:00:00.000Z',
      };
      const thread = {
        ...baseThread,
        hasMoreAfter: true,
        loadingMore: false,
        messages: [persistedContinue],
      };
      useThreadStore.setState({
        selectedThreadId: 't1',
        activeThread: thread,
        threadDataById: { t1: thread },
      });
      mockGetThreadMessages.mockReturnValue(
        okAsync({
          messages: [
            {
              id: 'u2',
              threadId: 't1',
              role: 'user',
              content: 'continue',
              timestamp: '2026-01-02T00:00:00.000Z',
            },
          ],
          hasMoreAfter: false,
        }),
      );

      await useThreadStore.getState().loadNewerMessages('t1');

      const payload = useThreadStore.getState().threadDataById.t1;
      expect(payload.messages.map((m: { id: string }) => m.id)).toEqual(['u1', 'u2']);
    });
  });

  describe('message window cap', () => {
    const at = (i: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
    const assistant = (i: number) => ({
      id: `m${i}`,
      threadId: 't1',
      role: 'assistant' as const,
      content: `m${i}`,
      timestamp: at(i),
    });
    const range = (from: number, count: number) =>
      Array.from({ length: count }, (_, i) => assistant(from + i));
    const select = (thread: any) =>
      useThreadStore.setState({
        selectedThreadId: 't1',
        activeThread: thread,
        threadDataById: { t1: thread },
      });

    test('an older page drops the newest end past the cap and flags it loadable', async () => {
      select({ ...baseThread, hasMore: true, hasMoreAfter: false, messages: range(1000, 600) });
      mockGetThreadMessages.mockReturnValue(okAsync({ messages: range(800, 200), hasMore: true }));

      await useThreadStore.getState().loadOlderMessages('t1');

      const payload = useThreadStore.getState().threadDataById.t1;
      expect(payload.messages).toHaveLength(MAX_LOADED_MESSAGES);
      expect(payload.messages[0].id).toBe('m800');
      expect(payload.messages.at(-1)?.id).toBe('m1399');
      expect(payload.hasMoreAfter).toBe(true);
    });

    test('a newer page drops the oldest end past the cap and flags it loadable', async () => {
      select({
        ...baseThread,
        hasMore: false,
        hasMoreAfter: true,
        windowStart: 0,
        messages: range(0, 600),
      });
      mockGetThreadMessages.mockReturnValue(
        okAsync({ messages: range(600, 200), hasMoreAfter: false }),
      );

      await useThreadStore.getState().loadNewerMessages('t1');

      const payload = useThreadStore.getState().threadDataById.t1;
      expect(payload.messages).toHaveLength(MAX_LOADED_MESSAGES);
      expect(payload.messages[0].id).toBe('m200');
      expect(payload.hasMore).toBe(true);
      expect(payload.windowStart).toBe(200);
      expect(payload.hasMoreAfter).toBe(false);
    });

    test('a live message skipped while a newer page loads keeps the next page loadable', async () => {
      select({ ...baseThread, hasMoreAfter: true, messages: range(0, 3) });
      mockGetThreadMessages.mockImplementation(() => {
        // The WS handler leaves a message to paging while the request is in flight.
        noteSkippedLiveMessage('t1');
        return okAsync({ messages: [assistant(3)], hasMoreAfter: false });
      });

      await useThreadStore.getState().loadNewerMessages('t1');
      expect(useThreadStore.getState().threadDataById.t1.hasMoreAfter).toBe(true);

      // The next page finds nothing new and nothing was skipped meanwhile.
      mockGetThreadMessages.mockReturnValue(okAsync({ messages: [], hasMoreAfter: false }));
      await useThreadStore.getState().loadNewerMessages('t1');
      expect(useThreadStore.getState().threadDataById.t1.hasMoreAfter).toBe(false);
    });
  });

  describe('loadMessagesUntil', () => {
    const msg = (id: string, timestamp: string) => ({
      id,
      threadId: 't1',
      role: 'assistant' as const,
      content: id,
      timestamp,
    });

    test('returns true immediately when the message is already loaded', async () => {
      const thread = {
        ...baseThread,
        hasMore: true,
        messages: [msg('m5', '2026-01-05T00:00:00.000Z')],
      };
      useThreadStore.setState({ threadDataById: { t1: thread } });

      const found = await useThreadStore.getState().loadMessagesUntil('t1', 'm5');

      expect(found).toBe(true);
      expect(mockGetThreadMessages).not.toHaveBeenCalled();
    });

    test('pages older history until the target message lands in the store', async () => {
      const thread = {
        ...baseThread,
        hasMore: true,
        loadingMore: false,
        messages: [msg('m5', '2026-01-05T00:00:00.000Z')],
      };
      useThreadStore.setState({ threadDataById: { t1: thread } });
      mockGetThreadMessages
        .mockReturnValueOnce(
          okAsync({ messages: [msg('m4', '2026-01-04T00:00:00.000Z')], hasMore: true }),
        )
        .mockReturnValueOnce(
          okAsync({
            messages: [
              msg('m2', '2026-01-02T00:00:00.000Z'),
              msg('m3', '2026-01-03T00:00:00.000Z'),
            ],
            hasMore: true,
          }),
        );

      const found = await useThreadStore.getState().loadMessagesUntil('t1', 'm2');

      expect(found).toBe(true);
      expect(mockGetThreadMessages).toHaveBeenCalledTimes(2);
      const state = useThreadStore.getState().threadDataById.t1;
      expect(state.messages.map((m: { id: string }) => m.id)).toEqual(['m2', 'm3', 'm4', 'm5']);
      expect(state.loadingMore).toBe(false);
    });

    test('returns false when history is exhausted without finding the message', async () => {
      const thread = {
        ...baseThread,
        hasMore: true,
        loadingMore: false,
        messages: [msg('m5', '2026-01-05T00:00:00.000Z')],
      };
      useThreadStore.setState({ threadDataById: { t1: thread } });
      mockGetThreadMessages.mockReturnValue(
        okAsync({ messages: [msg('m4', '2026-01-04T00:00:00.000Z')], hasMore: false }),
      );

      const found = await useThreadStore.getState().loadMessagesUntil('t1', 'missing');

      expect(found).toBe(false);
      expect(useThreadStore.getState().threadDataById.t1.loadingMore).toBe(false);
    });

    test('returns false and resets loadingMore when a page fetch fails', async () => {
      const thread = {
        ...baseThread,
        hasMore: true,
        loadingMore: false,
        messages: [msg('m5', '2026-01-05T00:00:00.000Z')],
      };
      useThreadStore.setState({ threadDataById: { t1: thread } });
      mockGetThreadMessages.mockReturnValue(errAsync(new Error('network')));

      const found = await useThreadStore.getState().loadMessagesUntil('t1', 'm1');

      expect(found).toBe(false);
      expect(useThreadStore.getState().threadDataById.t1.loadingMore).toBe(false);
    });
  });

  describe('refreshThread', () => {
    test('merges recovered server messages into the active payload', async () => {
      const localMsg = {
        id: 'm1',
        threadId: 't1',
        role: 'user' as const,
        content: 'hello',
        timestamp: '2026-01-01T00:00:00.000Z',
      };
      const thread = {
        ...baseThread,
        status: 'running' as const,
        messages: [localMsg],
      };
      useThreadStore.setState({
        selectedThreadId: 't1',
        activeThread: thread,
        threadDataById: { t1: thread },
      });
      mockGetThread.mockReturnValue(
        okAsync({
          ...thread,
          messages: [
            localMsg,
            {
              id: 'm2',
              threadId: 't1',
              role: 'assistant',
              content: 'recovered while offline',
              timestamp: '2026-01-01T00:01:00.000Z',
            },
          ],
        }),
      );
      mockGetThreadEvents.mockReturnValue(
        okAsync({
          events: [
            {
              id: 'ev-compact',
              type: 'compact_boundary',
              data: JSON.stringify({
                trigger: 'auto',
                preTokens: 1000,
                timestamp: '2026-01-01T00:02:00.000Z',
              }),
              createdAt: '2026-01-01T00:02:00.000Z',
            },
          ],
        }),
      );

      await useThreadStore.getState().refreshThread('t1');

      const payload = useThreadStore.getState().threadDataById.t1;
      expect(payload.messages).toHaveLength(2);
      expect(payload.compactionEvents).toHaveLength(1);
      expect(payload.compactionEvents![0].preTokens).toBe(1000);
    });

    test('focus refresh reuses retained snapshot when settled thread is unchanged', async () => {
      resetThreadSnapshots();
      const messages = Array.from({ length: 20 }, (_, i) => ({
        id: `m${i + 1}`,
        threadId: 't1',
        role: (i % 2 === 0 ? 'user' : 'assistant') as MessageRole,
        content: `msg ${i + 1}`,
        timestamp: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
        toolCalls: [],
      }));
      const settled = {
        ...baseThread,
        status: 'completed' as const,
        messages,
        total: 20,
        windowStart: 0,
        hasMore: false,
        hasMoreAfter: false,
      };
      retainThreadSnapshot('t1', settled);
      useThreadStore.setState({
        selectedThreadId: 't1',
        activeThread: settled,
        threadDataById: { t1: settled },
      });
      mockGetThread.mockClear();
      mockGetThread.mockReturnValueOnce(
        okAsync({ ...settled, cost: 0.42, messages: [messages[19]] }),
      );
      mockGetThreadEvents.mockReturnValueOnce(okAsync({ events: [] }));

      await useThreadStore.getState().refreshThread('t1', { reuseSnapshot: true });

      expect(mockGetThread).toHaveBeenCalledTimes(1);
      expect(mockGetThread.mock.calls[0][1]).toBe(1);
      expect(useThreadStore.getState().threadDataById.t1.messages).toHaveLength(20);
      expect(useThreadStore.getState().threadDataById.t1.cost).toBe(0.42);
    });

    test('focus refresh fetches only new messages when settled thread grew', async () => {
      resetThreadSnapshots();
      const messages = Array.from({ length: 20 }, (_, i) => ({
        id: `m${i + 1}`,
        threadId: 't1',
        role: (i % 2 === 0 ? 'user' : 'assistant') as MessageRole,
        content: `msg ${i + 1}`,
        timestamp: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
        toolCalls: [],
      }));
      const m21 = {
        id: 'm21',
        threadId: 't1',
        role: 'assistant' as const,
        content: 'new reply',
        timestamp: new Date(Date.UTC(2026, 0, 1) + 20 * 60_000).toISOString(),
        toolCalls: [],
      };
      const settled = {
        ...baseThread,
        status: 'completed' as const,
        messages,
        total: 20,
        windowStart: 0,
        hasMore: false,
        hasMoreAfter: false,
      };
      retainThreadSnapshot('t1', settled);
      useThreadStore.setState({
        selectedThreadId: 't1',
        activeThread: settled,
        threadDataById: { t1: settled },
      });
      mockGetThread.mockClear();
      mockGetThreadMessages.mockClear();
      mockGetThread.mockReturnValueOnce(okAsync({ ...settled, total: 21, messages: [m21] }));
      mockGetThreadMessages.mockReturnValueOnce(
        okAsync({
          messages: [...messages.slice(10), m21],
          hasMore: true,
          hasMoreAfter: false,
          total: 21,
          windowStart: 10,
        }),
      );
      mockGetThreadEvents.mockReturnValueOnce(okAsync({ events: [] }));

      await useThreadStore.getState().refreshThread('t1', { reuseSnapshot: true });

      expect(mockGetThread).toHaveBeenCalledTimes(1);
      expect(mockGetThread.mock.calls[0][1]).toBe(1);
      expect(mockGetThreadMessages).toHaveBeenCalledTimes(1);
      expect(useThreadStore.getState().threadDataById.t1.messages.map((m) => m.id)).toContain(
        'm21',
      );
    });

    test('focus refresh falls back to a full load when the retained thread was running', async () => {
      resetThreadSnapshots();
      const m1 = {
        id: 'm1',
        threadId: 't1',
        role: 'user' as const,
        content: 'run',
        timestamp: '2026-01-01T00:00:00.000Z',
        toolCalls: [],
      };
      const m2 = {
        id: 'm2',
        threadId: 't1',
        role: 'assistant' as const,
        content: 'streaming',
        timestamp: '2026-01-01T00:01:00.000Z',
        toolCalls: [],
      };
      const running = {
        ...baseThread,
        status: 'running' as const,
        messages: [m1],
        total: 1,
        windowStart: 0,
        hasMore: false,
        hasMoreAfter: false,
      };
      retainThreadSnapshot('t1', running);
      useThreadStore.setState({
        selectedThreadId: 't1',
        activeThread: running,
        threadDataById: { t1: running },
      });
      mockGetThread.mockClear();
      mockGetThread
        .mockReturnValueOnce(okAsync({ ...running, total: 2, messages: [m2] }))
        .mockReturnValueOnce(okAsync({ ...running, total: 2, messages: [m1, m2] }));
      mockGetThreadEvents.mockReturnValueOnce(okAsync({ events: [] }));

      await useThreadStore.getState().refreshThread('t1', { reuseSnapshot: true });

      expect(mockGetThread).toHaveBeenCalledTimes(2);
      expect(mockGetThread.mock.calls[0][1]).toBe(1);
      expect(mockGetThread.mock.calls[1][1]).toBe(THREAD_MESSAGE_PAGE_SIZE);
      expect(useThreadStore.getState().threadDataById.t1.messages).toHaveLength(2);
    });
  });

  describe('refreshLoadedThreadLists', () => {
    test('refreshes every loaded project bucket', async () => {
      const t2 = { ...baseThread, id: 't2', projectId: 'p2', title: 'other' };
      useThreadStore.setState(
        withThreadIndex({
          ...seedThreads({ p1: [baseThread], p2: [t2] }),
          threadTotalByProject: { p1: 1, p2: 1 },
        }),
      );
      mockListThreads.mockImplementation((pid: string) => {
        if (pid === 'p1') return okAsync({ threads: [baseThread], total: 1 });
        return okAsync({ threads: [t2], total: 1 });
      });

      await useThreadStore.getState().refreshLoadedThreadLists();

      expect(mockListThreads).toHaveBeenCalledWith('p1', false, 50);
      expect(mockListThreads).toHaveBeenCalledWith('p2', false, 50);
      expect(readThreadIndex().threadsById.t2.title).toBe('other');
    });
  });

  describe('approveTool', () => {
    test('returns true when api succeeds', async () => {
      mockApproveTool.mockReturnValue(okAsync({ ok: true }));

      const ok = await useThreadStore.getState().approveTool('t1', 'Bash', true);

      expect(ok).toBe(true);
    });

    test('returns false when api fails', async () => {
      mockApproveTool.mockReturnValue(errAsync(new Error('denied')));

      const ok = await useThreadStore.getState().approveTool('t1', 'Bash', false);

      expect(ok).toBe(false);
    });
  });

  describe('searchThreadContent', () => {
    test('returns results on success and null on failure', async () => {
      mockSearchThreadContent.mockReturnValueOnce(
        okAsync({ results: [{ threadId: 't1', snippet: 'match' }] }),
      );
      mockSearchThreadContent.mockReturnValueOnce(errAsync(new Error('nope')));

      expect(await useThreadStore.getState().searchThreadContent('foo', 'p1')).toEqual({
        results: [{ threadId: 't1', snippet: 'match' }],
      });
      expect(await useThreadStore.getState().searchThreadContent('bar', 'p1')).toBeNull();
    });
  });

  describe('prefetchThread', () => {
    test('no-ops for empty id and active thread', () => {
      useThreadStore.setState({
        activeThread: { ...baseThread, id: 't1' },
      });

      useThreadStore.getState().prefetchThread('');
      useThreadStore.getState().prefetchThread('t1');

      expect(prefetchThreadData).not.toHaveBeenCalled();
    });

    test('delegates to prefetchThreadData for inactive threads', () => {
      useThreadStore.setState({ activeThread: null });

      useThreadStore.getState().prefetchThread('t2');

      expect(prefetchThreadData).toHaveBeenCalledWith('t2');
    });
  });

  describe('handleWSWorktreeSetupComplete', () => {
    test('clears setup progress and patches branch onto payload', () => {
      const thread = {
        ...baseThread,
        status: 'setting_up' as const,
        branch: 'old-branch',
      };
      useThreadStore.setState({
        ...seedThreads({ p1: [thread] }),
        threadDataById: { t1: thread },
        setupProgressByThread: {
          t1: [{ id: 'clone', label: 'Clone', status: 'running' as const }],
        },
        loadThreadsForProject: vi.fn(),
      });

      useThreadStore.getState().handleWSWorktreeSetupComplete('t1', {
        branch: 'feat/worktree',
      });

      expect(useThreadStore.getState().setupProgressByThread.t1).toBeUndefined();
      expect(useThreadStore.getState().threadDataById.t1.branch).toBe('feat/worktree');
    });
  });
});

// ── Data-layer integration (openspec adopt-tanstack-db-client) ────────
//
// Thread rows live in the threads collection; lists and the right pane's row
// fields are read from it. These cover the spec
// scenarios end-to-end through the real store.
describe('thread store actions on the threads collection', () => {
  const t1 = buildThread({ ...baseThread, stage: 'backlog' });

  beforeEach(() => {
    vi.clearAllMocks();
    useThreadStore.setState(
      withThreadIndex({
        ...seedThreads({ p1: [t1] }),
        scratchThreadIds: [],
        threadTotalByProject: { p1: 1 },
        selectedThreadId: 't1',
        threadDataById: { t1: { ...baseThread } },
        activeThread: { ...baseThread },
      }),
    );
  });

  const sidebarTitle = () => readThreadIndex().threadsById.t1?.title;
  const boardTitle = () => getThreadsData().readThread('t1')?.title;
  // The header reads the open thread through the detail view (payload + row).
  const headerTitle = () => readActiveThreadView(useThreadStore.getState())?.title;

  test('spec: rename is reflected in sidebar, board and header at once', async () => {
    const gate = deferred<unknown>();
    mockRenameThread.mockReturnValue(ResultAsync.fromSafePromise(gate.promise));

    const rename = useThreadStore.getState().renameThread('t1', 'p1', 'Renamed');
    expect([sidebarTitle(), boardTitle(), headerTitle()]).toEqual([
      'Renamed',
      'Renamed',
      'Renamed',
    ]);

    gate.resolve(undefined);
    await rename;
    expect([sidebarTitle(), boardTitle(), headerTitle()]).toEqual([
      'Renamed',
      'Renamed',
      'Renamed',
    ]);
  });

  test('a failed rename rolls back everywhere', async () => {
    mockRenameThread.mockReturnValue(errAsync({ type: 'INTERNAL', message: 'boom' }));
    await useThreadStore.getState().renameThread('t1', 'p1', 'Renamed');
    expect([sidebarTitle(), boardTitle(), headerTitle()]).toEqual(['thread', 'thread', 'thread']);
  });

  test('pin applies optimistically and rolls back on failure', async () => {
    mockPinThread.mockReturnValue(errAsync({ type: 'INTERNAL', message: 'boom' }));
    const pin = useThreadStore.getState().pinThread('t1', 'p1', true);
    expect(readThreadIndex().threadsById.t1.pinned).toBe(true);
    await pin;
    expect(readThreadIndex().threadsById.t1.pinned).toBeFalsy();
  });

  test('delete removes the row at once and restores it when the server refuses', async () => {
    const gate = deferred<void>();
    mockDeleteThread.mockReturnValue(
      new ResultAsync(
        gate.promise.then(() => errAsync({ type: 'INTERNAL', message: 'no' } as const)),
      ),
    );

    const pending = useThreadStore.getState().deleteThread('t1', 'p1');
    expect(readThreadIndex().threadsById.t1).toBeUndefined();

    gate.resolve();
    await pending;
    expect(readThreadIndex().threadsById.t1?.id).toBe('t1');
    expect(readThreadIndex().threadIdsByProject.p1).toEqual(['t1']);
    expect(useThreadStore.getState().selectedThreadId).toBe('t1');
  });

  test('a delete answered NOT_FOUND counts as done and does not resurrect the row', async () => {
    // Regression: two overlapping deletes; the loser got 404 and rolled the row back.
    mockDeleteThread.mockReturnValue(
      errAsync({ type: 'NOT_FOUND', message: 'Thread not found' } as const),
    );
    await useThreadStore.getState().deleteThread('t1', 'p1');
    expect(readThreadIndex().threadsById.t1).toBeUndefined();
    expect(readThreadIndex().threadIdsByProject.p1).toEqual([]);
    expect(useThreadStore.getState().selectedThreadId).toBeNull();
  });

  test('a confirmed delete drops the row, its list entry and the selection', async () => {
    mockDeleteThread.mockReturnValue(okAsync(undefined));
    await useThreadStore.getState().deleteThread('t1', 'p1');
    const state = useThreadStore.getState();
    expect(readThreadIndex().threadsById.t1).toBeUndefined();
    expect(readThreadIndex().threadIdsByProject.p1).toEqual([]);
    expect(state.selectedThreadId).toBeNull();
    expect(state.threadDataById.t1).toBeUndefined();
  });

  test('spec: thread deleted elsewhere leaves every list and clears the open view', () => {
    useThreadStore.getState().handleThreadDeleted('t1');
    const state = useThreadStore.getState();
    expect(readThreadIndex().threadsById.t1).toBeUndefined();
    expect(readThreadIndex().threadIdsByProject.p1).toEqual([]);
    expect(state.selectedThreadId).toBeNull();
    expect(state.activeThread).toBeNull();
    expect(mockDeleteThread).not.toHaveBeenCalled();
  });
});
