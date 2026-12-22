import { describe, test, expect, vi, beforeEach, mock } from 'bun:test';

const mocks = (() => ({
  tm: {
    getThread: vi.fn(),
    getThreadWithMessages: vi.fn(),
    createThread: vi.fn(async () => undefined),
    insertMessage: vi.fn(async () => 'msg-new'),
    insertToolCall: vi.fn(async () => 'tc-new'),
    updateToolCallOutput: vi.fn(async () => undefined),
    updateThread: vi.fn(async () => undefined),
  },
  projects: {
    resolveProjectPath: vi.fn(),
  },
  threadEventBus: {
    emit: vi.fn(),
  },
  getSessionMessages: vi.fn(),
  forkSession: vi.fn(),
  copyGitCheckpoint: vi.fn(async () => true),
  sendRemoteData: vi.fn(),
  deleteThread: vi.fn(async () => undefined),
}))();

mock.module('nanoid', () => ({ nanoid: () => 'fork-thread-id' }));

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

mock.module('../../lib/telemetry.js', () => ({
  metric: vi.fn(),
  startSpan: vi.fn(() => ({ end: vi.fn() })),
}));

mock.module('../../services/thread-manager.js', () => mocks.tm);

mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({ projects: mocks.projects, threads: { deleteThread: mocks.deleteThread } }),
}));

mock.module('../../services/remote-data-channel.js', () => ({
  sendRemoteData: mocks.sendRemoteData,
}));

mock.module('../../services/thread-event-bus.js', () => ({
  threadEventBus: mocks.threadEventBus,
}));

mock.module('../../services/git-checkpoints.js', () => ({
  copyGitCheckpoint: mocks.copyGitCheckpoint,
}));

mock.module('../../services/git-checkpoints.js', () => ({
  copyGitCheckpoint: mocks.copyGitCheckpoint,
}));

mock.module('@anthropic-ai/claude-agent-sdk', () => ({
  getSessionMessages: mocks.getSessionMessages,
  forkSession: mocks.forkSession,
}));

import { ok, err } from 'neverthrow';

import { forkThread } from '../../services/thread-service/fork.js';

const sourceThread = {
  id: 'src-1',
  userId: 'u-1',
  projectId: 'p-1',
  sessionId: 'sess-1',
  title: 'Original',
  mode: 'local',
  runtime: 'local',
  provider: 'claude',
  fileCheckpointingEnabled: 1,
  permissionMode: 'autoEdit',
  model: 'opus',
  branch: 'main',
  baseBranch: 'main',
  worktreePath: null,
};

describe('forkThread', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // A server without `data:copy_thread_messages`: the runner copies the rows.
    mocks.sendRemoteData.mockRejectedValue(new Error('operation is not allowed'));
    mocks.projects.resolveProjectPath.mockResolvedValue(ok('/repo'));
    mocks.tm.getThread.mockResolvedValue(sourceThread);
    mocks.tm.getThreadWithMessages.mockResolvedValue({
      ...sourceThread,
      messages: [
        { id: 'm-1', role: 'user', content: 'Hello', toolCalls: [] },
        { id: 'm-2', role: 'assistant', content: 'Hi', toolCalls: [] },
      ],
    });
  });

  test('returns 404 when source thread is missing', async () => {
    mocks.tm.getThread.mockResolvedValue(undefined);

    const result = await forkThread({
      sourceThreadId: 'missing',
      messageId: 'm-1',
      userId: 'u-1',
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.statusCode).toBe(404);
    }
  });

  test('returns 404 when user does not own the thread', async () => {
    const result = await forkThread({
      sourceThreadId: 'src-1',
      messageId: 'm-1',
      userId: 'other-user',
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.statusCode).toBe(404);
    }
  });

  test('forks a thread that has no provider session yet', async () => {
    mocks.tm.getThread.mockResolvedValue({ ...sourceThread, sessionId: null });

    const result = await forkThread({
      sourceThreadId: 'src-1',
      messageId: 'm-1',
      userId: 'u-1',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.createThread).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: null, contextRecoveryReason: 'forked' }),
    );
  });

  test.each([
    [1, 1],
    [0, 0],
  ])('a fork of a thread with readOnly %p has readOnly %p', async (readOnly, forked) => {
    mocks.tm.getThread.mockResolvedValue({ ...sourceThread, readOnly });
    const result = await forkThread({ sourceThreadId: 'src-1', messageId: 'm-1', userId: 'u-1' });
    expect(result.isOk()).toBe(true);
    expect(mocks.tm.createThread).toHaveBeenCalledWith(
      expect.objectContaining({ readOnly: forked }),
    );
  });

  test('returns 400 when fork point is not a user message', async () => {
    const result = await forkThread({
      sourceThreadId: 'src-1',
      messageId: 'm-2',
      userId: 'u-1',
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.statusCode).toBe(400);
      expect(result.error.message).toContain('user message');
    }
  });

  test('returns 400 when project path cannot be resolved', async () => {
    mocks.projects.resolveProjectPath.mockResolvedValue(err(new Error('no path')));

    const result = await forkThread({
      sourceThreadId: 'src-1',
      messageId: 'm-1',
      userId: 'u-1',
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.statusCode).toBe(400);
    }
  });

  test('forks a claude thread natively without touching the SDK transcript', async () => {
    // Regression: the SDK looked for the transcript under the runtime's own
    // CLAUDE_CONFIG_DIR, not the thread profile's, and failed with
    // "Could not locate matching message in agent session transcript".
    const result = await forkThread({
      sourceThreadId: 'src-1',
      messageId: 'm-1',
      userId: 'u-1',
      title: 'Branch A',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.getSessionMessages).not.toHaveBeenCalled();
    expect(mocks.forkSession).not.toHaveBeenCalled();
    expect(mocks.tm.createThread).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'fork-thread-id',
        sessionId: null,
        contextRecoveryReason: 'forked',
        parentThreadId: 'src-1',
        title: 'Branch A',
        status: 'idle',
        stage: 'review',
      }),
    );
    // The fork message and the agent's answer to it.
    expect(mocks.tm.insertMessage).toHaveBeenCalledTimes(2);
    // The fork inherits the source's Git checkpoint so it can rewind to m-1.
    expect(mocks.copyGitCheckpoint).toHaveBeenCalledWith({
      cwd: '/repo',
      from: { threadId: 'src-1', messageId: 'm-1' },
      to: { threadId: 'fork-thread-id', messageId: 'msg-new' },
    });
    expect(mocks.tm.updateThread).toHaveBeenCalledWith('fork-thread-id', {
      fileCheckpointingEnabled: 1,
    });
    if (result.isOk()) expect(result.value.fileCheckpointingEnabled).toBe(1);
    expect(mocks.threadEventBus.emit).toHaveBeenCalledWith(
      'thread:created',
      expect.objectContaining({ threadId: 'fork-thread-id' }),
    );
  });

  test('re-points the source Git checkpoints at the copied user messages', async () => {
    mocks.tm.getThread.mockResolvedValue({ ...sourceThread, fileCheckpointingEnabled: 1 });
    mocks.tm.insertMessage.mockResolvedValueOnce('new-user-1');

    const result = await forkThread({
      sourceThreadId: 'src-1',
      messageId: 'm-1',
      userId: 'u-1',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.copyGitCheckpoint).toHaveBeenCalledWith({
      cwd: '/repo',
      from: { threadId: 'src-1', messageId: 'm-1' },
      to: { threadId: 'fork-thread-id', messageId: 'new-user-1' },
    });
    expect(mocks.tm.updateThread).toHaveBeenCalledWith('fork-thread-id', {
      fileCheckpointingEnabled: 1,
    });
    if (result.isOk()) expect(result.value.fileCheckpointingEnabled).toBe(1);
  });

  test('keeps rewind disabled on the fork when no checkpoint could be copied', async () => {
    mocks.tm.getThread.mockResolvedValue({ ...sourceThread, fileCheckpointingEnabled: 1 });
    mocks.copyGitCheckpoint.mockRejectedValueOnce(new Error('not a git repo'));

    const result = await forkThread({
      sourceThreadId: 'src-1',
      messageId: 'm-1',
      userId: 'u-1',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.updateThread).not.toHaveBeenCalled();
  });

  test("copies the fork message's turn, up to the next user message, with source timestamps", async () => {
    mocks.tm.getThreadWithMessages.mockResolvedValue({
      ...sourceThread,
      messages: [
        { id: 'm-1', role: 'user', content: 'Hello', timestamp: 't1', toolCalls: [] },
        { id: 'm-2', role: 'assistant', content: 'Hi', timestamp: 't2', toolCalls: [] },
        { id: 'm-3', role: 'assistant', content: 'Done', timestamp: 't3', toolCalls: [] },
        { id: 'm-4', role: 'user', content: 'Next', timestamp: 't4', toolCalls: [] },
        { id: 'm-5', role: 'assistant', content: 'Later', timestamp: 't5', toolCalls: [] },
      ],
    });

    const result = await forkThread({ sourceThreadId: 'src-1', messageId: 'm-1', userId: 'u-1' });

    expect(result.isOk()).toBe(true);
    expect(
      mocks.tm.insertMessage.mock.calls.map((c: any[]) => [c[0].content, c[0].timestamp]),
    ).toEqual([
      ['Hello', 't1'],
      ['Hi', 't2'],
      ['Done', 't3'],
    ]);
  });

  test('copies only through the fork message when the answer is left out', async () => {
    const result = await forkThread({
      sourceThreadId: 'src-1',
      messageId: 'm-1',
      userId: 'u-1',
      includeResponse: false,
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.insertMessage).toHaveBeenCalledTimes(1);
  });

  test('remaps a parent tool call copied in an earlier message', async () => {
    mocks.tm.insertMessage.mockResolvedValueOnce('new-msg-1').mockResolvedValueOnce('new-msg-2');
    mocks.tm.insertToolCall
      .mockResolvedValueOnce('new-tc-parent')
      .mockResolvedValueOnce('new-tc-child');
    mocks.tm.getThreadWithMessages.mockResolvedValue({
      ...sourceThread,
      messages: [
        { id: 'm-1', role: 'user', content: 'Hello', toolCalls: [] },
        {
          id: 'm-2',
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'tc-parent', name: 'Agent', input: '{}', parentToolCallId: null }],
        },
        {
          id: 'm-3',
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'tc-child', name: 'Read', input: '{}', parentToolCallId: 'tc-parent' }],
        },
      ],
    });

    const result = await forkThread({ sourceThreadId: 'src-1', messageId: 'm-1', userId: 'u-1' });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.insertToolCall).toHaveBeenLastCalledWith(
      expect.objectContaining({ name: 'Read', parentToolCallId: 'new-tc-parent' }),
    );
  });

  describe('copied by the server', () => {
    test('asks the server to copy, and re-points checkpoints at its new ids', async () => {
      mocks.sendRemoteData.mockResolvedValue({
        type: 'data:copy_thread_messages_response',
        messages: [
          { sourceId: 'm-1', newId: 'n-1', role: 'user' },
          { sourceId: 'm-2', newId: 'n-2', role: 'assistant' },
        ],
      });

      const result = await forkThread({ sourceThreadId: 'src-1', messageId: 'm-1', userId: 'u-1' });

      expect(result.isOk()).toBe(true);
      expect(mocks.sendRemoteData).toHaveBeenCalledWith('data:copy_thread_messages', {
        threadId: 'fork-thread-id',
        sourceThreadId: 'src-1',
        messageId: 'm-1',
        excludeResponse: false,
      });
      // Nothing is read back or written row by row.
      expect(mocks.tm.getThreadWithMessages).not.toHaveBeenCalled();
      expect(mocks.tm.insertMessage).not.toHaveBeenCalled();
      expect(mocks.copyGitCheckpoint).toHaveBeenCalledTimes(1);
      expect(mocks.copyGitCheckpoint).toHaveBeenCalledWith({
        cwd: '/repo',
        from: { threadId: 'src-1', messageId: 'm-1' },
        to: { threadId: 'fork-thread-id', messageId: 'n-1' },
      });
    });

    test('asks for the message alone when the answer is left out', async () => {
      mocks.sendRemoteData.mockResolvedValue({ messages: [] });

      await forkThread({
        sourceThreadId: 'src-1',
        messageId: 'm-1',
        userId: 'u-1',
        includeResponse: false,
      });

      expect(mocks.sendRemoteData).toHaveBeenCalledWith(
        'data:copy_thread_messages',
        expect.objectContaining({ excludeResponse: true }),
      );
    });

    test.each([
      ['message-not-found', 404],
      ['not-user-message', 400],
      ['source-not-found', 404],
    ])('maps the refusal %s to %i and removes the empty fork', async (error, status) => {
      mocks.sendRemoteData.mockResolvedValue({ type: 'data:copy_thread_messages_response', error });

      const result = await forkThread({ sourceThreadId: 'src-1', messageId: 'm-1', userId: 'u-1' });

      expect(result.isErr()).toBe(true);
      if (result.isErr()) expect(result.error.statusCode).toBe(status);
      expect(mocks.deleteThread).toHaveBeenCalledWith('fork-thread-id');
      expect(mocks.threadEventBus.emit).not.toHaveBeenCalled();
    });

    test('a lost connection fails the fork without the runner-side copy', async () => {
      mocks.sendRemoteData.mockRejectedValue(new Error('runner session is not active'));

      const result = await forkThread({ sourceThreadId: 'src-1', messageId: 'm-1', userId: 'u-1' });

      expect(result.isErr()).toBe(true);
      expect(mocks.tm.insertMessage).not.toHaveBeenCalled();
      expect(mocks.deleteThread).toHaveBeenCalledWith('fork-thread-id');
    });
  });

  test('returns 404 when fork message id is missing', async () => {
    const result = await forkThread({
      sourceThreadId: 'src-1',
      messageId: 'missing',
      userId: 'u-1',
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.statusCode).toBe(404);
      expect(result.error.message).toContain('Message not found');
    }
  });

  test('copies nested tool calls with remapped parent ids', async () => {
    mocks.tm.insertMessage.mockResolvedValueOnce('new-msg-1');
    mocks.tm.insertToolCall
      .mockResolvedValueOnce('new-tc-parent')
      .mockResolvedValueOnce('new-tc-child');
    mocks.tm.getThreadWithMessages.mockResolvedValue({
      ...sourceThread,
      messages: [
        {
          id: 'm-1',
          role: 'user',
          content: 'Hello',
          toolCalls: [
            {
              id: 'tc-parent',
              name: 'Bash',
              input: '{}',
              output: 'done',
              parentToolCallId: null,
            },
            {
              id: 'tc-child',
              name: 'Read',
              input: '{}',
              output: 'file',
              parentToolCallId: 'tc-parent',
            },
          ],
        },
      ],
    });

    const result = await forkThread({
      sourceThreadId: 'src-1',
      messageId: 'm-1',
      userId: 'u-1',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.tm.insertToolCall).toHaveBeenCalledTimes(2);
    expect(mocks.tm.insertToolCall).toHaveBeenLastCalledWith(
      expect.objectContaining({ parentToolCallId: 'new-tc-parent' }),
    );
    expect(mocks.tm.updateToolCallOutput).toHaveBeenCalledTimes(2);
  });

  test.each(['codex', 'gemini', 'pi', 'custom'])(
    'forks a %s thread natively and marks it for context recovery',
    async (provider) => {
      mocks.tm.getThread.mockResolvedValue({ ...sourceThread, provider });
      // No checkpoint exists for the source message: the fork stays without
      // rewind support instead of pointing at a ref that is not there.
      mocks.copyGitCheckpoint.mockResolvedValueOnce(false);

      const result = await forkThread({
        sourceThreadId: 'src-1',
        messageId: 'm-1',
        userId: 'u-1',
      });

      expect(result.isOk()).toBe(true);
      expect(mocks.getSessionMessages).not.toHaveBeenCalled();
      expect(mocks.tm.updateThread).not.toHaveBeenCalled();
      expect(mocks.tm.createThread).toHaveBeenCalledWith(
        expect.objectContaining({
          provider,
          sessionId: null,
          contextRecoveryReason: 'forked',
          fileCheckpointingEnabled: 0,
          title: 'Fork: Original',
        }),
      );
    },
  );
});
