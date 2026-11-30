import { beforeAll, describe, test, expect, spyOn, vi, beforeEach, mock } from 'bun:test';

import type { DomainError } from '@funny/shared/errors';
import { okAsync, errAsync } from 'neverthrow';

import { readProjects } from '@/data/projects/read';
import { buildProject } from '@/data/projects/testing';
import { readThreadIndex } from '@/data/threads/read';
import { buildThread, buildThreadWithMessages, withThreadIndex } from '@/data/threads/testing';
import { gitApi } from '@/lib/api/git';
import { useAppStore } from '@/stores/app-store';
import { readActiveThreadView } from '@/stores/thread-view';

import { buildMessage } from '../helpers/builders-stores';
import { readProjectThreads, seedThreads } from '../helpers/seed-thread-state';

// project-store and thread-store now import the specific api/* modules
// directly (not the barrel). Mock those plus the barrel for legacy callers.
const { mockProjectsApi, mockThreadsApi } = (() => ({
  mockProjectsApi: {
    listProjects: vi.fn(),
    listBranches: vi
      .fn()
      .mockReturnValue(Promise.resolve({ isOk: () => false, isErr: () => true })),
  },
  mockThreadsApi: {
    listThreads: vi.fn(),
    getThread: vi.fn(),
    getThreadEvents: vi.fn(),
    archiveThread: vi.fn(),
    getGitStatuses: vi.fn().mockReturnValue({ isOk: () => false, isErr: () => true }),
  },
}))();

mock.module('@/lib/api', () => ({
  api: { ...mockProjectsApi, ...mockThreadsApi },
}));
mock.module('@/lib/api/projects', () => ({ projectsApi: mockProjectsApi }));
mock.module('@/lib/api/threads', () => ({ threadsApi: mockThreadsApi }));

const mockApi = { ...mockProjectsApi, ...mockThreadsApi };

// The git status loader reads gitApi directly; keep it off the network. Never
// restored: loads the last tests start can land after the file's tests end, and
// this file's global (setup.ts makes every file run in its own) dies with it.
beforeAll(() => {
  spyOn(gitApi, 'getGitStatuses').mockImplementation(
    () => ({ isOk: () => false, isErr: () => true }) as never,
  );
});

describe('AppStore', () => {
  beforeEach(() => {
    // Reset store to initial state
    useAppStore.setState(
      withThreadIndex({
        projects: [],
        threadsById: {},
        threadIdsByProject: {},
        scratchThreadIds: [],
        activeThread: null,
        selectedProjectId: null,
        selectedThreadId: null,
        expandedProjects: new Set<string>(),
        openPanels: {},
        newThreadProjectId: null,
      }),
    );
    vi.clearAllMocks();
  });

  describe('Initial state', () => {
    test('has empty projects', () => {
      expect(readProjects()).toEqual([]);
    });

    test('has no active thread', () => {
      expect(useAppStore.getState().activeThread).toBeNull();
    });

    test('has no selected project', () => {
      expect(useAppStore.getState().selectedProjectId).toBeNull();
    });

    test('review pane is closed', () => {
      expect(useAppStore.getState().openPanels.right !== undefined).toBe(false);
    });
  });

  describe('loadProjects', () => {
    test('fetches and stores projects', async () => {
      const mockProjects = [
        buildProject({ name: 'Project 1', path: '/tmp/p1', createdAt: '2024-01-01' }),
      ];
      mockApi.listProjects.mockReturnValueOnce(okAsync(mockProjects));
      mockApi.listThreads.mockReturnValue(okAsync({ threads: [], total: 0, hasMore: false }));

      await useAppStore.getState().loadProjects();
      expect(readProjects()).toEqual(mockProjects);
    });
  });

  describe('loadThreadsForProject', () => {
    test('fetches and stores threads', async () => {
      const mockThreads = [buildThread({ title: 'Thread 1' })];
      mockApi.listThreads.mockReturnValueOnce(
        okAsync({ threads: mockThreads, total: 1, hasMore: false }),
      );

      await useAppStore.getState().loadThreadsForProject('p1');
      expect(readProjectThreads(useAppStore.getState(), 'p1')).toEqual(mockThreads);
    });
  });

  describe('toggleProject', () => {
    test('expands a collapsed project', () => {
      mockApi.listThreads.mockReturnValueOnce(okAsync({ threads: [], total: 0, hasMore: false }));

      useAppStore.getState().toggleProject('p1');
      expect(useAppStore.getState().expandedProjects.has('p1')).toBe(true);
    });

    test('collapses an expanded project', () => {
      useAppStore.setState({ expandedProjects: new Set(['p1']) });

      useAppStore.getState().toggleProject('p1');
      expect(useAppStore.getState().expandedProjects.has('p1')).toBe(false);
    });
  });

  describe('selectProject', () => {
    test('sets selectedProjectId', () => {
      mockApi.listThreads.mockReturnValueOnce(okAsync({ threads: [], total: 0, hasMore: false }));

      useAppStore.getState().selectProject('p1');
      expect(useAppStore.getState().selectedProjectId).toBe('p1');
    });

    test('does not auto-expand the project', () => {
      mockApi.listThreads.mockReturnValueOnce(okAsync({ threads: [], total: 0, hasMore: false }));

      useAppStore.getState().selectProject('p1');
      // selectProject no longer auto-expands; it only sets selectedProjectId
      expect(useAppStore.getState().expandedProjects.has('p1')).toBe(false);
    });

    test('clears selection with null', () => {
      useAppStore.setState({ selectedProjectId: 'p1' });

      useAppStore.getState().selectProject(null);
      expect(useAppStore.getState().selectedProjectId).toBeNull();
    });
  });

  describe('selectThread', () => {
    test('fetches thread and sets activeThread', async () => {
      const mockThread = buildThreadWithMessages({ title: 'Test' });
      mockApi.getThread.mockReturnValueOnce(okAsync(mockThread));
      mockApi.getThreadEvents.mockReturnValueOnce(okAsync({ events: [] }));
      mockApi.listThreads.mockReturnValueOnce(okAsync({ threads: [], total: 0, hasMore: false }));

      await useAppStore.getState().selectThread('t1');
      // selectThread enriches the thread with initInfo, resultInfo, waitingReason
      expect(useAppStore.getState().activeThread).toMatchObject(mockThread);
      expect(useAppStore.getState().selectedThreadId).toBe('t1');
    });

    test('clears activeThread with null', async () => {
      useAppStore.setState({ activeThread: buildThreadWithMessages() });

      await useAppStore.getState().selectThread(null);
      expect(useAppStore.getState().activeThread).toBeNull();
    });

    test('clears activeThread and selectedThreadId on fetch error', async () => {
      const error: DomainError = { type: 'NOT_FOUND', message: 'Not found' };
      mockApi.getThread.mockReturnValueOnce(errAsync(error));
      mockApi.getThreadEvents.mockReturnValueOnce(errAsync(error));

      await useAppStore.getState().selectThread('nonexistent');
      expect(useAppStore.getState().activeThread).toBeNull();
      expect(useAppStore.getState().selectedThreadId).toBeNull();
    });
  });

  describe('openPanel / closeRightPanel', () => {
    test('opens review pane', () => {
      useAppStore.getState().openPanel('review');
      expect(useAppStore.getState().openPanels.right !== undefined).toBe(true);
    });

    test('closes review pane', () => {
      useAppStore.setState({ openPanels: { right: 'review' } });
      useAppStore.getState().closeRightPanel();
      expect(useAppStore.getState().openPanels.right !== undefined).toBe(false);
    });
  });

  describe('startNewThread / cancelNewThread', () => {
    test('startNewThread sets newThreadProjectId', () => {
      useAppStore.getState().startNewThread('p1');
      expect(useAppStore.getState().newThreadProjectId).toBe('p1');
      expect(useAppStore.getState().selectedProjectId).toBe('p1');
      expect(useAppStore.getState().activeThread).toBeNull();
    });

    test('cancelNewThread clears newThreadProjectId', () => {
      useAppStore.setState({ newThreadProjectId: 'p1' });
      useAppStore.getState().cancelNewThread();
      expect(useAppStore.getState().newThreadProjectId).toBeNull();
    });
  });

  describe('archiveThread', () => {
    test('marks thread as archived (optimistic) and keeps it in list', async () => {
      mockApi.archiveThread.mockReturnValueOnce(okAsync({}));

      useAppStore.setState({
        selectedThreadId: 't1',
        activeThread: buildThreadWithMessages(),
        ...seedThreads({
          p1: [buildThread(), buildThread({ id: 't2' })],
        }),
      });

      await useAppStore.getState().archiveThread('t1', 'p1');
      // Thread stays in list but with archived: true (optimistic update)
      expect(readProjectThreads(useAppStore.getState(), 'p1')).toHaveLength(2);
      const archivedThread = readProjectThreads(useAppStore.getState(), 'p1').find(
        (t) => t.id === 't1',
      );
      expect(archivedThread?.archived).toBe(true);
      // The open thread's detail view shows the flag too (row fields come from the row)
      expect(readActiveThreadView(useAppStore.getState())?.archived).toBe(true);
    });
  });

  describe('appendOptimisticMessage', () => {
    test('adds user message to active thread', () => {
      useAppStore.setState({
        activeThread: buildThreadWithMessages(),
        ...seedThreads({ p1: [buildThread()] }),
      });

      useAppStore.getState().appendOptimisticMessage('t1', 'Hello agent');

      const state = useAppStore.getState();
      expect(state.activeThread!.messages).toHaveLength(1);
      expect(state.activeThread!.messages[0].content).toBe('Hello agent');
      expect(state.activeThread!.messages[0].role).toBe('user');
      expect(state.activeThread!.status).toBe('running');
    });

    test('does nothing if threadId does not match active thread', () => {
      useAppStore.setState({
        activeThread: buildThreadWithMessages(),
      });

      useAppStore.getState().appendOptimisticMessage('t2', 'Hello');
      expect(useAppStore.getState().activeThread!.messages).toHaveLength(0);
    });
  });

  describe('WebSocket event handlers', () => {
    describe('handleWSMessage', () => {
      test('adds new message to active thread', () => {
        useAppStore.setState({
          activeThread: buildThreadWithMessages(),
        });

        useAppStore.getState().handleWSMessage('t1', {
          messageId: 'msg1',
          role: 'assistant',
          content: 'Hello',
        });

        const messages = useAppStore.getState().activeThread!.messages;
        expect(messages).toHaveLength(1);
        expect(messages[0].content).toBe('Hello');
        expect(messages[0].id).toBe('msg1');
      });

      test('updates existing message by messageId', () => {
        useAppStore.setState({
          activeThread: buildThreadWithMessages({
            messages: [buildMessage({ id: 'msg1', content: 'Partial', timestamp: '' })],
          }),
        });

        useAppStore.getState().handleWSMessage('t1', {
          messageId: 'msg1',
          role: 'assistant',
          content: 'Partial content complete',
        });

        const messages = useAppStore.getState().activeThread!.messages;
        expect(messages).toHaveLength(1);
        expect(messages[0].content).toBe('Partial content complete');
      });

      test('ignores messages for different thread', () => {
        useAppStore.setState({
          activeThread: buildThreadWithMessages(),
        });

        useAppStore.getState().handleWSMessage('t2', {
          role: 'assistant',
          content: 'Hello',
        });

        expect(useAppStore.getState().activeThread!.messages).toHaveLength(0);
      });
    });

    describe('handleWSToolCall', () => {
      test('attaches tool call to last assistant message', () => {
        useAppStore.setState({
          activeThread: buildThreadWithMessages({
            messages: [buildMessage({ id: 'msg1', content: 'Using tool', toolCalls: [] })],
          }),
        });

        useAppStore.getState().handleWSToolCall('t1', {
          messageId: 'msg1',
          name: 'Read',
          input: { file: 'test.ts' },
        });

        const msg = useAppStore.getState().activeThread!.messages[0];
        expect(msg.toolCalls).toHaveLength(1);
        expect(msg.toolCalls![0].name).toBe('Read');
      });

      test('creates placeholder assistant message when none exists', () => {
        useAppStore.setState({
          activeThread: buildThreadWithMessages(),
        });

        useAppStore.getState().handleWSToolCall('t1', {
          name: 'Edit',
          input: {},
        });

        const messages = useAppStore.getState().activeThread!.messages;
        expect(messages).toHaveLength(1);
        expect(messages[0].role).toBe('assistant');
        expect(messages[0].toolCalls).toHaveLength(1);
      });
    });

    describe('handleWSStatus', () => {
      test('updates thread status in threadsByProject', () => {
        useAppStore.setState({
          ...seedThreads({ p1: [buildThread({ status: 'running' })] }),
          activeThread: buildThreadWithMessages({ status: 'running' }),
        });

        useAppStore.getState().handleWSStatus('t1', { status: 'completed' });

        expect(readProjectThreads(useAppStore.getState(), 'p1')[0].status).toBe('completed');
        expect(useAppStore.getState().activeThread!.status).toBe('completed');
      });
    });

    describe('handleWSResult', () => {
      test('updates thread cost and status to completed', () => {
        useAppStore.setState({
          ...seedThreads({
            p1: [buildThread({ status: 'running', cost: 0 })],
          }),
          activeThread: buildThreadWithMessages({ status: 'running', cost: 0 }),
        });

        useAppStore.getState().handleWSResult('t1', { cost: 0.05 });

        expect(useAppStore.getState().activeThread!.status).toBe('completed');
        expect(useAppStore.getState().activeThread!.cost).toBe(0.05);
      });
    });
  });

  // ── Edge cases ──────────────────────────────────────────────────

  describe('Edge cases', () => {
    test('handleWSResult without cost uses existing cost', () => {
      useAppStore.setState({
        ...seedThreads({
          p1: [buildThread({ status: 'running', cost: 0.03 })],
        }),
        activeThread: buildThreadWithMessages({ status: 'running', cost: 0.03 }),
      });

      useAppStore.getState().handleWSResult('t1', {});

      expect(useAppStore.getState().activeThread!.cost).toBe(0.03);
      expect(useAppStore.getState().activeThread!.status).toBe('completed');
    });

    test('handleWSResult with cost=0 sets cost to 0', () => {
      useAppStore.setState({
        ...seedThreads({
          p1: [buildThread({ status: 'running', cost: 0.03 })],
        }),
        activeThread: buildThreadWithMessages({ status: 'running', cost: 0.03 }),
      });

      useAppStore.getState().handleWSResult('t1', { cost: 0 });

      expect(useAppStore.getState().activeThread!.cost).toBe(0);
    });

    test('handleWSStatus does not crash when threadsByProject is empty', () => {
      useAppStore.setState(
        withThreadIndex({
          threadsById: {},
          threadIdsByProject: {},
          activeThread: null,
        }),
      );

      // Should not throw
      useAppStore.getState().handleWSStatus('t1', { status: 'completed' });
      expect(readThreadIndex().threadIdsByProject).toEqual({});
    });

    test('handleWSMessage without messageId generates a UUID', () => {
      useAppStore.setState({
        activeThread: buildThreadWithMessages(),
      });

      useAppStore.getState().handleWSMessage('t1', {
        role: 'assistant',
        content: 'No messageId',
      });

      const messages = useAppStore.getState().activeThread!.messages;
      expect(messages).toHaveLength(1);
      expect(messages[0].id).toBeTruthy();
      expect(typeof messages[0].id).toBe('string');
    });

    test('rapid sequential handleWSMessage events', () => {
      useAppStore.setState({
        activeThread: buildThreadWithMessages(),
      });

      // Simulate rapid streaming updates with same messageId
      for (let i = 1; i <= 10; i++) {
        useAppStore.getState().handleWSMessage('t1', {
          messageId: 'stream-msg',
          role: 'assistant',
          content: 'x'.repeat(i * 100),
        });
      }

      const messages = useAppStore.getState().activeThread!.messages;
      // Should still be 1 message (all updates to same messageId)
      expect(messages).toHaveLength(1);
      expect(messages[0].content.length).toBe(1000);
    });

    test('handleWSToolCall attaches to last assistant, not first', () => {
      useAppStore.setState({
        activeThread: buildThreadWithMessages({
          messages: [
            buildMessage({ id: 'msg1', content: 'First', toolCalls: [] }),
            buildMessage({ id: 'msg2', role: 'user', content: 'Follow up' }),
            buildMessage({ id: 'msg3', content: 'Second', toolCalls: [] }),
          ],
        }),
      });

      useAppStore.getState().handleWSToolCall('t1', {
        messageId: 'msg3',
        name: 'Read',
        input: { file: 'test.ts' },
      });

      const messages = useAppStore.getState().activeThread!.messages;
      expect(messages[0].toolCalls).toHaveLength(0); // First assistant untouched
      expect(messages[2].toolCalls).toHaveLength(1); // Last assistant gets the tool call
    });

    test('handleWSToolCall with multiple tools on same message', () => {
      useAppStore.setState({
        activeThread: buildThreadWithMessages({
          messages: [buildMessage({ id: 'msg1', content: 'Working', toolCalls: [] })],
        }),
      });

      useAppStore.getState().handleWSToolCall('t1', { messageId: 'msg1', name: 'Read', input: {} });
      useAppStore.getState().handleWSToolCall('t1', { messageId: 'msg1', name: 'Edit', input: {} });
      useAppStore.getState().handleWSToolCall('t1', { messageId: 'msg1', name: 'Bash', input: {} });

      const msg = useAppStore.getState().activeThread!.messages[0];
      expect(msg.toolCalls).toHaveLength(3);
      expect(msg.toolCalls!.map((tc) => tc.name)).toEqual(['Read', 'Edit', 'Bash']);
    });

    test('appendOptimisticMessage also updates threadsByProject status', () => {
      useAppStore.setState({
        activeThread: buildThreadWithMessages(),
        ...seedThreads({ p1: [buildThread()] }),
      });

      useAppStore.getState().appendOptimisticMessage('t1', 'New task');

      const threadInList = readProjectThreads(useAppStore.getState(), 'p1')[0];
      expect(threadInList.status).toBe('running');
    });

    test('archiveThread does not clear selection for different thread', async () => {
      mockApi.archiveThread.mockReturnValueOnce(okAsync({}));

      useAppStore.setState({
        selectedThreadId: 't2',
        activeThread: buildThreadWithMessages({ id: 't2' }),
        ...seedThreads({
          p1: [buildThread(), buildThread({ id: 't2' })],
        }),
      });

      await useAppStore.getState().archiveThread('t1', 'p1');
      expect(useAppStore.getState().selectedThreadId).toBe('t2');
      expect(useAppStore.getState().activeThread).toBeTruthy();
    });

    test('refreshActiveThread does nothing when no active thread', async () => {
      useAppStore.setState({ activeThread: null });
      await useAppStore.getState().refreshActiveThread();
      expect(useAppStore.getState().activeThread).toBeNull();
    });

    test('refreshActiveThread silently handles API error', async () => {
      const error: DomainError = { type: 'INTERNAL', message: 'Server down' };
      mockApi.getThread.mockReturnValueOnce(errAsync(error));
      mockApi.getThreadEvents.mockReturnValueOnce(errAsync(error));

      useAppStore.setState({
        activeThread: buildThreadWithMessages(),
      });

      // Should not throw
      await useAppStore.getState().refreshActiveThread();
    });

    test('selectProject does not reload threads if already loaded', () => {
      useAppStore.setState({
        expandedProjects: new Set(['p1']),
        ...seedThreads({ p1: [buildThread()] }),
      });

      useAppStore.getState().selectProject('p1');
      // listThreads should NOT be called since threads are already loaded
      expect(mockApi.listThreads).not.toHaveBeenCalled();
    });

    test('toggleProject loads threads on first expand', () => {
      mockApi.listThreads.mockReturnValueOnce(okAsync({ threads: [], total: 0, hasMore: false }));

      useAppStore.getState().toggleProject('p1');
      expect(mockApi.listThreads).toHaveBeenCalledWith('p1', false, 50);
    });

    test('toggleProject does not reload threads on re-expand', () => {
      useAppStore.setState({
        ...seedThreads({ p1: [] }),
        expandedProjects: new Set<string>(),
      });

      useAppStore.getState().toggleProject('p1');
      expect(mockApi.listThreads).not.toHaveBeenCalled();
    });
  });
});
