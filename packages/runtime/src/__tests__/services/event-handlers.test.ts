import { describe, test, expect, vi, beforeEach, afterEach, mock } from 'bun:test';

import { advanceTimersByTimeAsync, mocked } from '@funny/test-kit';

const mocks = (() => ({
  emitGitStatusForThread: vi.fn(async () => undefined),
  threadEventBus: {
    on: vi.fn(),
    removeListener: vi.fn(),
  },
}))();

mock.module('../../utils/git-status-helpers.js', () => ({
  emitGitStatusForThread: mocks.emitGitStatusForThread,
}));

mock.module('../../services/thread-event-bus.js', () => ({
  threadEventBus: mocks.threadEventBus,
}));

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { agentCompletedGitStatusHandler } from '../../services/handlers/agent-completed-git-status-handler.js';
import { commentHandler } from '../../services/handlers/comment-handler.js';
import { gitCommitPersistenceHandler } from '../../services/handlers/git-event-persistence-handler.js';
import {
  clearGitStatusDebounce,
  gitStatusHandler,
} from '../../services/handlers/git-status-handler.js';
import { registerAllHandlers } from '../../services/handlers/handler-registry.js';
import { stageTransitionOnAgentStartHandler } from '../../services/handlers/stage-transition-on-agent-start-handler.js';
import { threadDeletedWsHandler } from '../../services/handlers/thread-deleted-ws-handler.js';
import { threadStageChangedWsHandler } from '../../services/handlers/thread-stage-changed-ws-handler.js';
import type { HandlerServiceContext } from '../../services/handlers/types.js';
import { createHandlerContext, nonTerminalStatus } from '../helpers/builders-handlers.js';

const { emitGitStatusForThread, threadEventBus } = mocks;

function makeCtx(overrides: Partial<HandlerServiceContext> = {}): HandlerServiceContext {
  return createHandlerContext(overrides);
}

describe('commentHandler', () => {
  test('inserts a system comment when agent completes', async () => {
    const ctx = makeCtx();
    await commentHandler.action(
      {
        threadId: 't-1',
        projectId: 'p-1',
        userId: 'u-1',
        worktreePath: null,
        cwd: '/tmp',
        status: 'completed',
        cost: 0.1234,
      },
      ctx,
    );

    expect(ctx.insertComment).toHaveBeenCalledWith({
      threadId: 't-1',
      userId: 'u-1',
      source: 'system',
      content: 'Agent completed. Cost: $0.1234',
    });
  });

  test('records stopped status without cost formatting', async () => {
    const ctx = makeCtx();
    await commentHandler.action(
      {
        threadId: 't-1',
        projectId: 'p-1',
        userId: 'u-1',
        worktreePath: null,
        cwd: '/tmp',
        status: 'stopped',
        cost: 0,
      },
      ctx,
    );

    expect(ctx.insertComment).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'Agent stopped by user.' }),
    );
  });

  test('ignores non-terminal statuses', async () => {
    const ctx = makeCtx();
    await commentHandler.action(
      {
        threadId: 't-1',
        projectId: 'p-1',
        userId: 'u-1',
        worktreePath: null,
        cwd: '/tmp',
        status: nonTerminalStatus('running'),
        cost: 0,
      },
      ctx,
    );

    expect(ctx.insertComment).not.toHaveBeenCalled();
  });
});

describe('threadDeletedWsHandler', () => {
  test('forwards deletion to the owning user', async () => {
    const ctx = makeCtx();
    await threadDeletedWsHandler.action({ threadId: 't-1', projectId: 'p-1', userId: 'u-1' }, ctx);

    expect(ctx.emitToUser).toHaveBeenCalledWith('u-1', {
      type: 'thread:deleted',
      threadId: 't-1',
      data: { projectId: 'p-1' },
    });
  });
});

describe('threadStageChangedWsHandler', () => {
  test('broadcasts kanban stage changes', async () => {
    const ctx = makeCtx();
    await threadStageChangedWsHandler.action(
      {
        threadId: 't-1',
        projectId: 'p-1',
        userId: 'u-1',
        fromStage: 'backlog',
        toStage: 'in_progress',
        cwd: '/repo',
        worktreePath: null,
      },
      ctx,
    );

    expect(ctx.emitToUser).toHaveBeenCalledWith('u-1', {
      type: 'thread:stage-changed',
      threadId: 't-1',
      data: {
        fromStage: 'backlog',
        toStage: 'in_progress',
        projectId: 'p-1',
      },
    });
  });
});

describe('gitCommitPersistenceHandler', () => {
  test('persists commit events and broadcasts thread:event', async () => {
    const ctx = makeCtx();
    await gitCommitPersistenceHandler.action(
      {
        threadId: 't-1',
        userId: 'u-1',
        projectId: 'p-1',
        cwd: '/repo',
        message: 'fix: bug',
        amend: false,
      },
      ctx,
    );

    expect(ctx.saveThreadEvent).toHaveBeenCalledWith(
      't-1',
      'git:commit',
      expect.objectContaining({ message: 'fix: bug' }),
    );
    expect(ctx.emitToUser).toHaveBeenCalledWith(
      'u-1',
      expect.objectContaining({
        type: 'thread:event',
        threadId: 't-1',
      }),
    );
  });
});

describe('stageTransitionOnAgentStartHandler', () => {
  test('filter accepts running backlog/planning/review threads only', async () => {
    const ctx = makeCtx({
      getThread: vi.fn(async () => ({
        id: 't-1',
        projectId: 'p-1',
        userId: 'u-1',
        status: 'running',
        stage: 'backlog',
      })),
    });

    expect(
      await stageTransitionOnAgentStartHandler.filter!(
        { threadId: 't-1', userId: 'u-1', projectId: 'p-1' },
        ctx,
      ),
    ).toBe(true);

    mocked(ctx.getThread).mockImplementation(async () => ({
      id: 't-1',
      projectId: 'p-1',
      userId: 'u-1',
      status: 'running',
      stage: 'in_progress',
    }));
    expect(
      await stageTransitionOnAgentStartHandler.filter!(
        { threadId: 't-1', userId: 'u-1', projectId: 'p-1' },
        ctx,
      ),
    ).toBe(false);

    mocked(ctx.getThread).mockImplementation(async () => ({
      id: 't-1',
      projectId: 'p-1',
      userId: 'u-1',
      status: 'completed',
      stage: 'review',
    }));
    expect(
      await stageTransitionOnAgentStartHandler.filter!(
        { threadId: 't-1', userId: 'u-1', projectId: 'p-1' },
        ctx,
      ),
    ).toBe(false);
  });

  test('moves thread to in_progress and notifies client', async () => {
    const ctx = makeCtx({
      getThread: vi.fn(async () => ({
        id: 't-1',
        projectId: 'p-1',
        userId: 'u-1',
        status: 'running',
        stage: 'planning',
      })),
    });

    await stageTransitionOnAgentStartHandler.action(
      { threadId: 't-1', userId: 'u-1', projectId: 'p-1' },
      ctx,
    );

    expect(ctx.updateThread).toHaveBeenCalledWith('t-1', { stage: 'in_progress' });
    expect(ctx.emitToUser).toHaveBeenCalledWith('u-1', {
      type: 'agent:status',
      threadId: 't-1',
      data: { status: 'running', stage: 'in_progress' },
    });
  });

  test('does not revive a thread that completed before action runs', async () => {
    const ctx = makeCtx({
      getThread: vi.fn(async () => ({
        id: 't-1',
        projectId: 'p-1',
        userId: 'u-1',
        status: 'completed',
        stage: 'review',
      })),
    });

    await stageTransitionOnAgentStartHandler.action(
      { threadId: 't-1', userId: 'u-1', projectId: 'p-1' },
      ctx,
    );

    expect(ctx.updateThread).not.toHaveBeenCalled();
    expect(ctx.emitToUser).not.toHaveBeenCalled();
  });
});

describe('agentCompletedGitStatusHandler', () => {
  test('refreshes git status after completion', async () => {
    const ctx = makeCtx();
    const event = {
      threadId: 't-1',
      projectId: 'p-1',
      userId: 'u-1',
      worktreePath: null,
      cwd: '/tmp/repo',
      status: 'completed' as const,
      cost: 0,
    };

    await agentCompletedGitStatusHandler.action(event, ctx);

    expect(emitGitStatusForThread).toHaveBeenCalledWith(event, ctx);
  });
});

describe('gitStatusHandler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    emitGitStatusForThread.mockClear();
  });

  afterEach(() => {
    clearGitStatusDebounce('t-1');
    vi.useRealTimers();
  });

  test('debounces git status emission', async () => {
    const ctx = makeCtx();

    await gitStatusHandler.action(
      { threadId: 't-1', userId: 'u-1', projectId: 'p-1', cwd: '/tmp', toolName: 'Write' },
      ctx,
    );
    await gitStatusHandler.action(
      { threadId: 't-1', userId: 'u-1', projectId: 'p-1', cwd: '/tmp', toolName: 'Write' },
      ctx,
    );

    expect(emitGitStatusForThread).not.toHaveBeenCalled();

    await advanceTimersByTimeAsync(500);

    expect(emitGitStatusForThread).toHaveBeenCalledTimes(1);
    expect(emitGitStatusForThread).toHaveBeenCalledWith(
      expect.objectContaining({ detectBranchDrift: false }),
      ctx,
    );
  });

  test('enables branch drift detection for Bash tool calls', async () => {
    const ctx = makeCtx();

    await gitStatusHandler.action(
      { threadId: 't-1', userId: 'u-1', projectId: 'p-1', cwd: '/tmp', toolName: 'Bash' },
      ctx,
    );
    await advanceTimersByTimeAsync(500);

    expect(emitGitStatusForThread).toHaveBeenCalledWith(
      expect.objectContaining({ detectBranchDrift: true }),
      ctx,
    );
  });

  test('preserves detectBranchDrift when Bash coalesces with an external watcher event and throttles rapid follow-ups', async () => {
    const ctx = makeCtx();

    await gitStatusHandler.action(
      { threadId: 't-1', userId: 'u-1', projectId: 'p-1', cwd: '/tmp', toolName: 'Bash' },
      ctx,
    );
    await gitStatusHandler.action(
      { threadId: 't-1', userId: 'u-1', projectId: 'p-1', cwd: '/tmp', toolName: 'external' },
      ctx,
    );
    await advanceTimersByTimeAsync(500);

    expect(emitGitStatusForThread).toHaveBeenCalledTimes(1);
    expect(emitGitStatusForThread).toHaveBeenLastCalledWith(
      expect.objectContaining({ detectBranchDrift: true }),
      ctx,
    );

    // Another event right after completion waits for the 2 s minimum interval.
    await gitStatusHandler.action(
      { threadId: 't-1', userId: 'u-1', projectId: 'p-1', cwd: '/tmp', toolName: 'external' },
      ctx,
    );
    await advanceTimersByTimeAsync(600);
    expect(emitGitStatusForThread).toHaveBeenCalledTimes(1);

    await advanceTimersByTimeAsync(1_500);
    expect(emitGitStatusForThread).toHaveBeenCalledTimes(2);
  });
});

describe('registerAllHandlers', () => {
  beforeEach(() => {
    threadEventBus.on.mockClear();
  });

  test('registers every handler on the event bus', () => {
    registerAllHandlers(makeCtx());

    expect(threadEventBus.on).toHaveBeenCalled();
    expect(threadEventBus.on.mock.calls.length).toBeGreaterThan(20);
  });

  test("drains the queue when a thread's background commands settle", () => {
    registerAllHandlers(makeCtx());

    const events = threadEventBus.on.mock.calls.map(([event]) => event);
    expect(events).toContain('thread:jobs-settled');
  });

  test('swallows handler errors without rethrowing', async () => {
    const ctx = makeCtx({
      insertComment: vi.fn(async () => {
        throw new Error('boom');
      }),
    });

    registerAllHandlers(ctx);

    const commentRegistration = threadEventBus.on.mock.calls.find(
      ([event]) => event === 'agent:completed',
    );
    expect(commentRegistration).toBeDefined();

    const wrappedListener: (payload: unknown) => Promise<void> = commentRegistration![1];
    await expect(
      wrappedListener({
        threadId: 't-1',
        projectId: 'p-1',
        userId: 'u-1',
        worktreePath: null,
        cwd: '/tmp',
        status: 'completed',
        cost: 0,
      }),
    ).resolves.toBeUndefined();
  });
});
