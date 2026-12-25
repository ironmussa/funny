import { describe, test, expect, vi, beforeEach, mock } from 'bun:test';

const mocks = (() => ({
  tm: {
    getThread: vi.fn(),
    getThreadWithMessages: vi.fn(),
    deleteMessagesAfter: vi.fn(async () => 2),
    updateThread: vi.fn(async () => undefined),
  },
  projects: {
    resolveProjectPath: vi.fn(),
  },
  forkThread: vi.fn(),
  restoreGitCheckpoint: vi.fn(),
}))();

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

mock.module('../../lib/telemetry.js', () => ({
  metric: vi.fn(),
  startSpan: vi.fn(() => ({ end: vi.fn() })),
}));

mock.module('../../services/thread-manager.js', () => mocks.tm);

mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({ projects: mocks.projects }),
}));

mock.module('../../services/thread-service/fork.js', () => ({
  forkThread: mocks.forkThread,
}));

// A rewind saves an undo snapshot first (track-user-and-scheduled-actions);
// git-undo.test.ts covers that. Here the wrapper passes through.
const rewinds: Array<{ target: unknown; messageId: string }> = [];
mock.module('../../services/git-destructive.js', () => ({
  rewindTracked: (target: unknown, messageId: string, run: () => unknown) => {
    rewinds.push({ target, messageId });
    return run();
  },
}));

mock.module('../../services/git-checkpoints.js', () => ({
  restoreGitCheckpoint: mocks.restoreGitCheckpoint,
}));

import { ok, err } from 'neverthrow';

import { registerAgentRunnerControl } from '../../services/agent-runner-control.js';
import { ThreadServiceError } from '../../services/thread-service/helpers.js';
import { admitTurn, isRewinding } from '../../services/thread-service/rewind-claims.js';
import { rewindCode, forkAndRewind } from '../../services/thread-service/rewind.js';

const claudeThread = {
  id: 't-1',
  userId: 'u-1',
  projectId: 'p-1',
  sessionId: 'sess-1',
  provider: 'claude',
  fileCheckpointingEnabled: 1,
  status: 'idle',
  worktreePath: null,
};

const dbMessages = [
  { id: 'm-user-1', role: 'user', timestamp: '2024-01-01T00:00:00Z' },
  { id: 'm-asst-1', role: 'assistant', timestamp: '2024-01-01T00:01:00Z' },
  { id: 'm-user-2', role: 'user', timestamp: '2024-01-01T00:02:00Z' },
];

const agent = { turnOpen: false, starting: false };
// SAFETY: rewind asks the control only whether a turn is open or a start runs.
registerAgentRunnerControl({
  isTurnOpen: () => agent.turnOpen,
  isStarting: () => agent.starting,
} as any);

function seedAnchorMocks(thread: Record<string, unknown> = claudeThread) {
  mocks.tm.getThread.mockResolvedValue(thread);
  mocks.tm.getThreadWithMessages.mockResolvedValue({ ...thread, messages: dbMessages });
  mocks.projects.resolveProjectPath.mockResolvedValue(ok('/repo'));
  mocks.restoreGitCheckpoint.mockResolvedValue({ canRewind: true, filesChanged: ['src/a.ts'] });
}

describe('rewindCode — validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projects.resolveProjectPath.mockResolvedValue(ok('/repo'));
  });

  test('reads a window around the anchor, not the whole thread', async () => {
    seedAnchorMocks();

    await rewindCode({ threadId: 't-1', messageId: 'm-user-2', userId: 'u-1' });

    expect(mocks.tm.getThreadWithMessages).toHaveBeenCalledWith('t-1', expect.any(Number), {
      messageAnchorId: 'm-user-2',
    });
  });

  test('returns 404 when thread is missing', async () => {
    mocks.tm.getThread.mockResolvedValue(undefined);

    const result = await rewindCode({ threadId: 'missing', messageId: 'm-user-1', userId: 'u-1' });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(404);
  });

  test('returns 404 when user does not own thread', async () => {
    mocks.tm.getThread.mockResolvedValue({ ...claudeThread, userId: 'other' });

    const result = await rewindCode({ threadId: 't-1', messageId: 'm-user-1', userId: 'u-1' });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(404);
  });

  test('returns 400 for a scratch thread (no git, no checkpoints)', async () => {
    mocks.tm.getThread.mockResolvedValue({ ...claudeThread, isScratch: 1 });

    const result = await rewindCode({ threadId: 't-1', messageId: 'm-user-1', userId: 'u-1' });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(400);
    expect(mocks.restoreGitCheckpoint).not.toHaveBeenCalled();
  });

  test('returns 400 when file checkpointing was disabled', async () => {
    mocks.tm.getThread.mockResolvedValue({ ...claudeThread, fileCheckpointingEnabled: 0 });

    const result = await rewindCode({ threadId: 't-1', messageId: 'm-user-1', userId: 'u-1' });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.statusCode).toBe(400);
      expect(result.error.message).toContain('checkpointing');
    }
  });

  test('does not require a provider session: checkpoints are funny-native', async () => {
    seedAnchorMocks({ ...claudeThread, sessionId: null });

    const result = await rewindCode({ threadId: 't-1', messageId: 'm-user-1', userId: 'u-1' });

    expect(result.isOk()).toBe(true);
  });

  test('returns 409 when agent is still running', async () => {
    mocks.tm.getThread.mockResolvedValue({ ...claudeThread, status: 'running' });

    const result = await rewindCode({ threadId: 't-1', messageId: 'm-user-1', userId: 'u-1' });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(409);
  });

  test('returns 404 when anchor message is missing', async () => {
    seedAnchorMocks();

    const result = await rewindCode({ threadId: 't-1', messageId: 'missing', userId: 'u-1' });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(404);
  });

  test('returns 400 when anchor is not a user message', async () => {
    seedAnchorMocks();

    const result = await rewindCode({ threadId: 't-1', messageId: 'm-asst-1', userId: 'u-1' });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(400);
    expect(mocks.restoreGitCheckpoint).not.toHaveBeenCalled();
  });
});

describe('rewindCode — success and failures', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedAnchorMocks();
  });

  test.each(['claude', 'codex', 'gemini'])(
    'restores the Git checkpoint for a %s thread, truncates DB messages and drops the session',
    async (provider) => {
      seedAnchorMocks({ ...claudeThread, provider });

      const result = await rewindCode({ threadId: 't-1', messageId: 'm-user-2', userId: 'u-1' });

      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value.newSessionId).toBeNull();
        expect(result.value.deletedMessageCount).toBe(2);
        expect(result.value.rewind.filesChanged).toEqual(['src/a.ts']);
      }
      expect(mocks.restoreGitCheckpoint).toHaveBeenCalledWith({
        threadId: 't-1',
        messageId: 'm-user-2',
        cwd: '/repo',
      });
      expect(mocks.tm.deleteMessagesAfter).toHaveBeenCalledWith('t-1', 'm-user-2');
      // Recorded as an undoable rewind of this thread, for the caller.
      expect(rewinds.at(-1)).toEqual({
        target: expect.objectContaining({ userId: 'u-1', threadId: 't-1', cwd: '/repo' }),
        messageId: 'm-user-2',
      });
      expect(mocks.tm.updateThread).toHaveBeenCalledWith(
        't-1',
        expect.objectContaining({
          sessionId: null,
          contextRecoveryReason: 'rewound',
          fileCheckpointingEnabled: 1,
          status: 'idle',
        }),
      );
    },
  );

  test('restores inside the worktree when the thread has one', async () => {
    seedAnchorMocks({ ...claudeThread, worktreePath: '/repo/.worktrees/t-1' });

    await rewindCode({ threadId: 't-1', messageId: 'm-user-1', userId: 'u-1' });

    expect(mocks.restoreGitCheckpoint).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: '/repo/.worktrees/t-1' }),
    );
  });

  test('returns 400 and does not truncate when the checkpoint is unavailable', async () => {
    mocks.restoreGitCheckpoint.mockResolvedValue({
      canRewind: false,
      filesChanged: [],
      error: 'No Git checkpoint exists for this message',
    });

    const result = await rewindCode({ threadId: 't-1', messageId: 'm-user-2', userId: 'u-1' });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.statusCode).toBe(400);
      expect(result.error.message).toContain('checkpoint');
    }
    expect(mocks.tm.deleteMessagesAfter).not.toHaveBeenCalled();
    expect(mocks.tm.updateThread).not.toHaveBeenCalled();
  });
});

describe('forkAndRewind', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedAnchorMocks();
    mocks.forkThread.mockResolvedValue(
      ok({
        id: 't-fork',
        sessionId: null,
        worktreePath: '/repo/.worktrees/t-fork',
      }),
    );
  });

  test("forks the thread then restores the source checkpoint in the fork's cwd", async () => {
    const result = await forkAndRewind({
      sourceThreadId: 't-1',
      messageId: 'm-user-1',
      userId: 'u-1',
      title: 'Rewound fork',
    });

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.thread.id).toBe('t-fork');
      expect(result.value.rewind.filesChanged).toEqual(['src/a.ts']);
    }
    expect(mocks.forkThread).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceThreadId: 't-1',
        messageId: 'm-user-1',
        title: 'Rewound fork',
        // The code goes back to before the answer, so the transcript does too.
        includeResponse: false,
      }),
    );
    expect(mocks.restoreGitCheckpoint).toHaveBeenCalledWith({
      threadId: 't-1',
      messageId: 'm-user-1',
      cwd: '/repo/.worktrees/t-fork',
    });
    // The source transcript is left untouched.
    expect(mocks.tm.deleteMessagesAfter).not.toHaveBeenCalled();
  });

  test('works for Codex threads too', async () => {
    seedAnchorMocks({ ...claudeThread, provider: 'codex' });

    const result = await forkAndRewind({
      sourceThreadId: 't-1',
      messageId: 'm-user-1',
      userId: 'u-1',
    });

    expect(result.isOk()).toBe(true);
    expect(mocks.forkThread).toHaveBeenCalled();
  });

  test('validates before forking: a missing checkpoint flag never forks', async () => {
    mocks.tm.getThread.mockResolvedValue({ ...claudeThread, fileCheckpointingEnabled: 0 });

    const result = await forkAndRewind({
      sourceThreadId: 't-1',
      messageId: 'm-user-1',
      userId: 'u-1',
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(400);
    expect(mocks.forkThread).not.toHaveBeenCalled();
  });

  test('propagates forkThread errors', async () => {
    mocks.forkThread.mockResolvedValue(err(new ThreadServiceError('Fork failed', 500)));

    const result = await forkAndRewind({
      sourceThreadId: 't-1',
      messageId: 'm-user-1',
      userId: 'u-1',
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.message).toBe('Fork failed');
  });

  test('returns 400 when the checkpoint cannot be restored after forking', async () => {
    mocks.restoreGitCheckpoint.mockResolvedValue({
      canRewind: false,
      filesChanged: [],
      error: 'Failed to restore Git checkpoint: boom',
    });

    const result = await forkAndRewind({
      sourceThreadId: 't-1',
      messageId: 'm-user-1',
      userId: 'u-1',
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.statusCode).toBe(400);
  });
});

describe('rewindCode — a live agent or a rewind in progress', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    agent.turnOpen = false;
    agent.starting = false;
  });

  test.each([
    ['a turn is open (stored status stale or waiting)', 'turnOpen'],
    ['the agent is starting', 'starting'],
  ] as const)('refuses with 409 when %s', async (_name, field) => {
    seedAnchorMocks({ ...claudeThread, status: 'waiting' });
    agent[field] = true;

    const result = await rewindCode({ threadId: 't-1', messageId: 'm-user-1', userId: 'u-1' });

    expect(result._unsafeUnwrapErr().statusCode).toBe(409);
    expect(mocks.restoreGitCheckpoint).not.toHaveBeenCalled();
    expect(mocks.tm.deleteMessagesAfter).not.toHaveBeenCalled();
  });

  test('the thread is claimed for the whole rewind, and a second one is refused', async () => {
    seedAnchorMocks();
    let release!: () => void;
    mocks.restoreGitCheckpoint.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ canRewind: true, filesChanged: [] });
        }),
    );

    const first = rewindCode({ threadId: 't-1', messageId: 'm-user-1', userId: 'u-1' });
    expect(isRewinding('t-1')).toBe(true);
    const second = await rewindCode({ threadId: 't-1', messageId: 'm-user-1', userId: 'u-1' });
    expect(second._unsafeUnwrapErr().statusCode).toBe(409);

    await Bun.sleep(5);
    release();
    expect((await first).isOk()).toBe(true);
    expect(isRewinding('t-1')).toBe(false);
  });

  test('is refused while a send or an approval prepares a turn of the thread', async () => {
    seedAnchorMocks();
    const release = admitTurn('t-1');
    try {
      const refused = await rewindCode({ threadId: 't-1', messageId: 'm-user-1', userId: 'u-1' });
      expect(refused._unsafeUnwrapErr().statusCode).toBe(409);
      expect(mocks.restoreGitCheckpoint).not.toHaveBeenCalled();
      expect(mocks.tm.deleteMessagesAfter).not.toHaveBeenCalled();
    } finally {
      release();
    }
    expect(isRewinding('t-1')).toBe(false);
  });
});

describe('forkAndRewind — a live agent or a rewind in progress', () => {
  const params = { sourceThreadId: 't-1', messageId: 'm-user-1', userId: 'u-1' };

  beforeEach(() => {
    vi.clearAllMocks();
    agent.turnOpen = false;
    agent.starting = false;
    seedAnchorMocks();
    mocks.forkThread.mockResolvedValue(ok({ id: 't-fork', sessionId: null, worktreePath: null }));
  });

  // The fork works in the source's folder: restoring its files is restoring the source's.
  test.each(['turnOpen', 'starting'] as const)(
    "is refused before forking while the source's agent is live (%s)",
    async (field) => {
      agent[field] = true;
      const refused = await forkAndRewind(params);
      expect(refused._unsafeUnwrapErr().statusCode).toBe(409);
      expect(mocks.forkThread).not.toHaveBeenCalled();
      expect(mocks.restoreGitCheckpoint).not.toHaveBeenCalled();
    },
  );

  test('is refused while a message is being sent to the source', async () => {
    const release = admitTurn('t-1');
    try {
      expect((await forkAndRewind(params))._unsafeUnwrapErr().statusCode).toBe(409);
      expect(mocks.forkThread).not.toHaveBeenCalled();
    } finally {
      release();
    }
  });

  test('holds the source until its files are restored, and lets it go when it fails', async () => {
    let heldAtFork = false;
    let heldAtRestore = false;
    mocks.forkThread.mockImplementation(async () => {
      heldAtFork = isRewinding('t-1');
      return ok({ id: 't-fork', sessionId: null, worktreePath: null });
    });
    mocks.restoreGitCheckpoint.mockImplementation(async () => {
      heldAtRestore = isRewinding('t-1');
      return { canRewind: false, filesChanged: [], error: 'boom' };
    });

    expect((await forkAndRewind(params)).isErr()).toBe(true);
    expect([heldAtFork, heldAtRestore]).toEqual([true, true]);
    expect(isRewinding('t-1')).toBe(false);
  });
});
