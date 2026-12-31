/**
 * Tests for agent-completed-queue-handler.ts
 *
 * Verifies that when an agent completes, the handler:
 * 1. Dequeues the next message from the queue
 * 2. Starts the agent with the dequeued message
 * 3. Emits a queue update event to the user
 * 4. Re-enqueues the message if startAgent fails
 * 5. Drains forced queues (non-queue modes) and scratch threads (no project)
 * 6. Does nothing if the queue is empty
 */
import { describe, test, expect, vi } from 'bun:test';

import { internal } from '@funny/shared/errors';
import { mocked } from '@funny/test-kit';
import { errAsync, okAsync } from 'neverthrow';

import { registerAgentRunnerControl } from '../../services/agent-runner-control.js';
import {
  agentCompletedQueueHandler,
  followUpQueuedHandler,
  jobsSettledQueueHandler,
  queueRunHandler,
} from '../../services/handlers/agent-completed-queue-handler.js';
import type { HandlerServiceContext } from '../../services/handlers/types.js';
import { scratchPathFor } from '../../services/thread-context.js';
import type { AgentCompletedEvent } from '../../services/thread-event-bus.js';
import { startTurnChain, turnChainDepth } from '../../services/thread-message-chain.js';
import { claimRewind, releaseRewind } from '../../services/thread-service/rewind-claims.js';

// ── Helpers ────────────────────────────────────────────────────

function makeEvent(overrides: Partial<AgentCompletedEvent> = {}): AgentCompletedEvent {
  return {
    threadId: 't-1',
    projectId: 'p-1',
    userId: 'u-1',
    worktreePath: null,
    cwd: '/projects/test',
    status: 'completed',
    cost: 0.05,
    ...overrides,
  };
}

function makeQueueEntry(overrides: Record<string, any> = {}) {
  return {
    id: 'q-1',
    threadId: 't-1',
    content: 'Queued prompt',
    provider: null,
    model: null,
    permissionMode: null,
    images: null,
    allowedTools: null,
    disallowedTools: null,
    fileReferences: null,
    sortOrder: 0,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function makeCtx(overrides: Partial<HandlerServiceContext> = {}): HandlerServiceContext {
  return {
    getThread: vi.fn(async () => ({
      id: 't-1',
      projectId: 'p-1',
      userId: 'u-1',
      model: 'opus',
      provider: 'claude',
      permissionMode: 'autoEdit',
      worktreePath: null,
    })),
    getProject: vi.fn(async () => ({
      id: 'p-1',
      path: '/projects/test',
      followUpMode: 'queue',
    })),
    dequeueMessage: vi.fn(async () => null),
    enqueueMessage: vi.fn(async () => makeQueueEntry()),
    queueCount: vi.fn(async () => 0),
    peekMessage: vi.fn(async () => null),
    hasRunningJob: vi.fn(async () => false),
    isTurnOpen: vi.fn(() => false),
    startAgent: vi.fn(() => okAsync(undefined)),
    emitToUser: vi.fn(),
    broadcast: vi.fn(),
    log: vi.fn(),
    updateThread: vi.fn(),
    insertMessage: vi.fn(async () => 'msg-1'),
    insertComment: vi.fn(),
    getGitStatusSummary: vi.fn(),
    deriveGitSyncState: vi.fn(),
    saveThreadEvent: vi.fn(async () => {}),
    ...overrides,
  };
}

// ── Tests ────────────────────────────────────────────────────

describe('agentCompletedQueueHandler', () => {
  test('has correct metadata', () => {
    expect(agentCompletedQueueHandler.name).toBe('drain-message-queue-on-completion');
    expect(agentCompletedQueueHandler.event).toBe('agent:completed');
  });

  // ── Skips (no-op scenarios) ─────────────────────────────

  test('does nothing when thread is not found', async () => {
    const ctx = makeCtx({ getThread: vi.fn(async () => undefined) });
    await agentCompletedQueueHandler.action(makeEvent(), ctx);

    expect(ctx.dequeueMessage).not.toHaveBeenCalled();
    expect(ctx.startAgent).not.toHaveBeenCalled();
  });

  test('does nothing when a project thread has no project', async () => {
    const ctx = makeCtx({ getProject: vi.fn(async () => undefined) });
    await agentCompletedQueueHandler.action(makeEvent(), ctx);

    expect(ctx.dequeueMessage).not.toHaveBeenCalled();
    expect(ctx.startAgent).not.toHaveBeenCalled();
  });

  // A non-queue project still parks follow-ups in the queue when the send
  // forced it (`forceQueue`) or queued to avoid cutting a heavy-thinking turn.
  // Those must drain too, or they are stranded (#194).
  test.each(['interrupt', 'steer'])(
    'drains a forced queue when followUpMode is "%s"',
    async (followUpMode) => {
      const entry = makeQueueEntry({ content: 'Forced follow-up' });
      const ctx = makeCtx({
        getProject: vi.fn(async () => ({ id: 'p-1', path: '/test', followUpMode })),
        dequeueMessage: vi.fn(async () => entry),
      });
      await agentCompletedQueueHandler.action(makeEvent(), ctx);

      expect(ctx.dequeueMessage).toHaveBeenCalledWith('t-1');
      expect(ctx.startAgent).toHaveBeenCalledTimes(1);
      expect(mocked(ctx.startAgent).mock.calls[0][1]).toBe('Forced follow-up');
      expect(mocked(ctx.startAgent).mock.calls[0][2]).toBe('/test');
    },
  );

  test('leaves the queue intact when the working directory cannot be resolved', async () => {
    const ctx = makeCtx({
      getThread: vi.fn(async () => ({
        id: 't-1',
        projectId: 'p-1',
        userId: 'u-1',
        mode: 'worktree',
        worktreePath: null,
      })),
      dequeueMessage: vi.fn(async () => makeQueueEntry()),
    });
    await agentCompletedQueueHandler.action(makeEvent(), ctx);

    expect(ctx.dequeueMessage).not.toHaveBeenCalled();
    expect(ctx.startAgent).not.toHaveBeenCalled();
  });

  test('a queued message waits for a rewind of its thread', async () => {
    const ctx = makeCtx({ dequeueMessage: vi.fn(async () => makeQueueEntry()) });
    claimRewind('t-1');
    const draining = agentCompletedQueueHandler.action(makeEvent(), ctx);
    await Bun.sleep(5);
    const sentDuring = mocked(ctx.startAgent).mock.calls.length;
    releaseRewind('t-1');
    await draining;

    expect(sentDuring).toBe(0);
    expect(ctx.startAgent).toHaveBeenCalledTimes(1);
  });

  test('leaves a scratch queue intact when its ids fail the scratch path check', async () => {
    const ctx = makeCtx({
      getThread: vi.fn(async () => ({
        id: 't-1',
        projectId: '',
        userId: '../escape',
        isScratch: true,
        mode: 'local',
      })),
      dequeueMessage: vi.fn(async () => makeQueueEntry()),
    });
    await agentCompletedQueueHandler.action(makeEvent({ projectId: '' }), ctx);

    expect(ctx.dequeueMessage).not.toHaveBeenCalled();
    expect(ctx.startAgent).not.toHaveBeenCalled();
  });

  test('drains a scratch thread queue (no project) in its scratch directory', async () => {
    const entry = makeQueueEntry({ content: 'Scratch follow-up' });
    const ctx = makeCtx({
      getThread: vi.fn(async () => ({
        id: 't-1',
        projectId: '',
        userId: 'u-1',
        isScratch: true,
        mode: 'local',
        model: 'opus',
        provider: 'claude',
        permissionMode: 'autoEdit',
        worktreePath: null,
      })),
      getProject: vi.fn(async () => undefined),
      dequeueMessage: vi.fn(async () => entry),
    });
    await agentCompletedQueueHandler.action(makeEvent({ projectId: '' }), ctx);

    expect(ctx.startAgent).toHaveBeenCalledTimes(1);
    const [, prompt, cwd] = mocked(ctx.startAgent).mock.calls[0];
    expect(prompt).toBe('Scratch follow-up');
    expect(cwd).toBe(scratchPathFor('u-1', 't-1'));
  });

  test('does nothing when queue is empty (dequeue returns null)', async () => {
    const ctx = makeCtx({ dequeueMessage: vi.fn(async () => null) });
    await agentCompletedQueueHandler.action(makeEvent(), ctx);

    expect(ctx.dequeueMessage).toHaveBeenCalledWith('t-1');
    expect(ctx.startAgent).not.toHaveBeenCalled();
  });

  // ── Happy path ──────────────────────────────────────────

  test('dequeues and starts agent with the next message', async () => {
    const entry = makeQueueEntry({ content: 'Do the thing' });
    const ctx = makeCtx({
      dequeueMessage: vi.fn(async () => entry),
      queueCount: vi.fn(async () => 0),
      peekMessage: vi.fn(async () => null),
    });

    await agentCompletedQueueHandler.action(makeEvent(), ctx);

    expect(ctx.dequeueMessage).toHaveBeenCalledWith('t-1');
    expect(ctx.startAgent).toHaveBeenCalledWith(
      't-1',
      'Do the thing',
      '/projects/test', // cwd = project.path (worktreePath is null)
      'opus', // thread.model
      'autoEdit', // thread.permissionMode
      undefined, // images (null → undefined)
      undefined, // disallowedTools
      undefined, // allowedTools
      'claude', // thread.provider
      false, // skipMessageInsert — message was queued without persisting; insert now
    );
  });

  test('uses worktreePath as cwd when available', async () => {
    const entry = makeQueueEntry();
    const ctx = makeCtx({
      getThread: vi.fn(async () => ({
        id: 't-1',
        projectId: 'p-1',
        userId: 'u-1',
        model: 'opus',
        provider: 'claude',
        permissionMode: 'autoEdit',
        mode: 'worktree',
        worktreePath: '/tmp/worktree-1',
      })),
      dequeueMessage: vi.fn(async () => entry),
      queueCount: vi.fn(async () => 0),
      peekMessage: vi.fn(async () => null),
    });

    await agentCompletedQueueHandler.action(makeEvent(), ctx);

    // cwd (3rd arg) should be worktreePath, not project.path
    expect(ctx.startAgent).toHaveBeenCalled();
    const callArgs = mocked(ctx.startAgent).mock.calls[0];
    expect(callArgs[2]).toBe('/tmp/worktree-1');
  });

  test('uses message-level overrides for model/provider/permissionMode', async () => {
    const entry = makeQueueEntry({
      content: 'Use sonnet',
      model: 'sonnet',
      provider: 'openai',
      permissionMode: 'manual',
      images: '[{"type":"base64","data":"abc"}]',
      disallowedTools: '["Bash"]',
      allowedTools: '["Read"]',
    });
    const ctx = makeCtx({
      dequeueMessage: vi.fn(async () => entry),
      queueCount: vi.fn(async () => 0),
      peekMessage: vi.fn(async () => null),
    });

    await agentCompletedQueueHandler.action(makeEvent(), ctx);

    expect(ctx.startAgent).toHaveBeenCalledWith(
      't-1',
      'Use sonnet',
      '/projects/test',
      'sonnet', // message-level model
      'manual', // message-level permissionMode
      [{ type: 'base64', data: 'abc' }], // parsed images
      ['Bash'], // parsed disallowedTools
      ['Read'], // parsed allowedTools
      'openai', // message-level provider
      false,
    );
  });

  // ── Queue update emission ───────────────────────────────

  test('emits queue update event to user after starting agent', async () => {
    const entry = makeQueueEntry({ content: 'Hello queue' });
    const nextEntry = makeQueueEntry({ id: 'q-2', content: 'Next in line', sortOrder: 1 });
    const ctx = makeCtx({
      dequeueMessage: vi.fn(async () => entry),
      queueCount: vi.fn(async () => 1),
      peekMessage: vi.fn(async () => nextEntry),
    });

    await agentCompletedQueueHandler.action(makeEvent(), ctx);

    expect(ctx.emitToUser).toHaveBeenCalledWith('u-1', {
      type: 'thread:queue_update',
      threadId: 't-1',
      data: {
        threadId: 't-1',
        queuedCount: 1,
        nextMessage: 'Next in line',
        dequeuedMessage: 'Hello queue',
        dequeuedImages: undefined,
      },
    });
  });

  test('broadcasts queue update when thread has no userId', async () => {
    const entry = makeQueueEntry();
    const ctx = makeCtx({
      getThread: vi.fn(async () => ({
        id: 't-1',
        projectId: 'p-1',
        userId: '', // falsy userId
        model: 'opus',
        provider: 'claude',
        permissionMode: 'autoEdit',
        worktreePath: null,
      })),
      dequeueMessage: vi.fn(async () => entry),
      queueCount: vi.fn(async () => 0),
      peekMessage: vi.fn(async () => null),
    });

    await agentCompletedQueueHandler.action(makeEvent(), ctx);

    expect(ctx.broadcast).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'thread:queue_update' }),
    );
    expect(ctx.emitToUser).not.toHaveBeenCalled();
  });

  // ── Error recovery (re-enqueue) ─────────────────────────

  test('re-enqueues message when startAgent fails', async () => {
    const entry = makeQueueEntry({
      content: 'Will fail',
      provider: 'claude',
      model: 'haiku',
      permissionMode: 'manual',
      images: '[{"type":"url"}]',
      allowedTools: '["Read"]',
      disallowedTools: '["Bash"]',
      fileReferences: '["file.ts"]',
    });
    const ctx = makeCtx({
      dequeueMessage: vi.fn(async () => entry),
      startAgent: vi.fn(() => errAsync(internal('Agent spawn failed'))),
    });

    await agentCompletedQueueHandler.action(makeEvent(), ctx);

    expect(ctx.enqueueMessage).toHaveBeenCalledWith('t-1', {
      content: 'Will fail',
      provider: 'claude',
      model: 'haiku',
      permissionMode: 'manual',
      images: '[{"type":"url"}]',
      allowedTools: '["Read"]',
      disallowedTools: '["Bash"]',
      fileReferences: '["file.ts"]',
      // It goes back to the place it had, not to the end.
      sortOrder: 0,
    });
  });

  test('logs critical error when re-enqueue also fails', async () => {
    const entry = makeQueueEntry({ id: 'q-fail' });
    const ctx = makeCtx({
      dequeueMessage: vi.fn(async () => entry),
      startAgent: vi.fn(() => errAsync(internal('Agent spawn failed'))),
      enqueueMessage: vi.fn(async () => {
        throw new Error('DB write failed');
      }),
    });

    // Should not throw — handler catches both errors
    await agentCompletedQueueHandler.action(makeEvent(), ctx);

    expect(ctx.log).toHaveBeenCalledWith(expect.stringContaining('CRITICAL'));
  });

  // ── Default follow-up mode ──────────────────────────────

  test('uses default follow-up mode when project has none set', async () => {
    // Default follow-up mode is 'queue', so handler should still try to dequeue
    const ctx = makeCtx({
      getProject: vi.fn(async () => ({ id: 'p-1', path: '/test', followUpMode: undefined })),
      dequeueMessage: vi.fn(async () => null),
    });

    await agentCompletedQueueHandler.action(makeEvent(), ctx);

    // With default 'queue' mode, dequeue should be called
    expect(ctx.dequeueMessage).toHaveBeenCalledWith('t-1');
  });

  // ── A message from another thread (thread-to-thread-messages) ──

  test('a queued thread message is saved as written by its sender and starts a deeper turn', async () => {
    const delivery = { id: 'm1', fromThreadId: 'a', fromTitle: 'Sender', chainDepth: 2 };
    const entry = makeQueueEntry({
      content: 'please fix it',
      threadMessage: JSON.stringify(delivery),
    });
    const ctx = makeCtx({ dequeueMessage: vi.fn(async () => entry) });
    await agentCompletedQueueHandler.action(makeEvent(), ctx);

    expect(ctx.insertMessage).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: 't-1', content: 'please fix it', author: 'thread:a' }),
    );
    const args = mocked(ctx.startAgent).mock.calls[0];
    expect(args[1]).toContain('Message from your owner\'s thread "Sender" (a)');
    expect(args[1]).toEndWith('please fix it');
    expect(args[9]).toBe(true); // already saved above
    expect(turnChainDepth('t-1')).toBe(2);
    expect(mocked(ctx.emitToUser).mock.calls[0][1].data.dequeuedAuthor).toBe('thread:a');
  });

  test('an ordinary queued follow-up starts a turn of depth 0', async () => {
    startTurnChain('t-1', { id: 'm0', fromThreadId: 'a', fromTitle: 'A', chainDepth: 3 });
    const ctx = makeCtx({ dequeueMessage: vi.fn(async () => makeQueueEntry()) });
    await agentCompletedQueueHandler.action(makeEvent(), ctx);
    expect(ctx.insertMessage).not.toHaveBeenCalled();
    expect(mocked(ctx.startAgent).mock.calls[0][9]).toBe(false);
    expect(turnChainDepth('t-1')).toBe(0);
  });
});

describe('the queue while a background command runs', () => {
  test('a turn that ends while the command runs leaves the queue for the command', async () => {
    const ctx = makeCtx({
      hasRunningJob: vi.fn(async () => true),
      dequeueMessage: vi.fn(async () => makeQueueEntry()),
    });
    await agentCompletedQueueHandler.action(makeEvent(), ctx);

    expect(ctx.hasRunningJob).toHaveBeenCalledWith('t-1');
    expect(ctx.dequeueMessage).not.toHaveBeenCalled();
    expect(ctx.startAgent).not.toHaveBeenCalled();
  });

  test('a command that ends without waking the agent sends the next queued message', async () => {
    expect(jobsSettledQueueHandler.event).toBe('thread:jobs-settled');
    const ctx = makeCtx({ dequeueMessage: vi.fn(async () => makeQueueEntry()) });
    await jobsSettledQueueHandler.action({ threadId: 't-1' }, ctx);

    expect(ctx.startAgent).toHaveBeenCalledTimes(1);
    expect(mocked(ctx.startAgent).mock.calls[0][1]).toBe('Queued prompt');
  });

  test('a direct send that starts while the drain prepares keeps the queued message', async () => {
    let releaseProject!: () => void;
    const projectRead = new Promise<void>((r) => (releaseProject = r));
    let turnOpen = false;
    const ctx = makeCtx({
      getProject: vi.fn(async () => {
        await projectRead;
        return { id: 'p-1', path: '/projects/test', followUpMode: 'queue' };
      }),
      dequeueMessage: vi.fn(async () => makeQueueEntry({ content: 'Queued prompt' })),
      isTurnOpen: vi.fn(() => turnOpen),
    });

    const draining = agentCompletedQueueHandler.action(makeEvent(), ctx);
    // The user's direct send starts the agent while the drain reads the project.
    turnOpen = true;
    releaseProject();
    await draining;

    expect(ctx.startAgent).not.toHaveBeenCalled();
    expect(ctx.enqueueMessage).toHaveBeenCalledWith(
      't-1',
      expect.objectContaining({ content: 'Queued prompt' }),
    );
  });

  test('two drains at once (a stop ends the turn and the command) send one message', async () => {
    const ctx = makeCtx({ dequeueMessage: vi.fn(async () => makeQueueEntry()) });
    await Promise.all([
      agentCompletedQueueHandler.action(makeEvent(), ctx),
      jobsSettledQueueHandler.action({ threadId: 't-1' }, ctx),
    ]);

    expect(ctx.dequeueMessage).toHaveBeenCalledTimes(1);
    expect(ctx.startAgent).toHaveBeenCalledTimes(1);
  });
});

// A follow-up was queued for a turn that ended between the decision to queue
// and the queue write: the turn's drain had found the queue empty, and the
// message stayed queued with an idle agent until some later turn ended.
describe('a follow-up queued after its turn ended', () => {
  const queuedOn = (status: string) =>
    makeCtx({
      getThread: vi.fn(async () => ({
        id: 't-1',
        projectId: 'p-1',
        userId: 'u-1',
        model: 'opus',
        provider: 'claude',
        permissionMode: 'autoEdit',
        worktreePath: null,
        status,
      })),
      dequeueMessage: vi.fn(async () => makeQueueEntry({ content: 'Late follow-up' })),
    });

  test('is sent when the thread has ended', async () => {
    // SAFETY: the filter only asks whether a turn is open; the rest of the control is unused here.
    registerAgentRunnerControl({ isTurnOpen: () => false } as any);
    const ctx = queuedOn('completed');
    expect(await followUpQueuedHandler.filter!({ threadId: 't-1' }, ctx)).toBe(true);
    await followUpQueuedHandler.action({ threadId: 't-1' }, ctx);
    expect(ctx.startAgent).toHaveBeenCalledTimes(1);
    expect(mocked(ctx.startAgent).mock.calls[0][1]).toBe('Late follow-up');
  });

  test.each(['running', 'waiting', 'setting_up'])(
    'waits while the thread is %s (its own turn end, or the answer, sends it)',
    async (status) => {
      const ctx = queuedOn(status);
      await followUpQueuedHandler.action({ threadId: 't-1' }, ctx);
      expect(ctx.dequeueMessage).not.toHaveBeenCalled();
      expect(ctx.startAgent).not.toHaveBeenCalled();
    },
  );
});

describe('the owner resumes the queue or sends a message now', () => {
  const threadIn = (status: string) =>
    vi.fn(async () => ({ id: 't-1', projectId: 'p-1', userId: 'u-1', worktreePath: null, status }));
  const queued = (overrides: Partial<HandlerServiceContext> = {}) =>
    makeCtx({
      getThread: threadIn('stopped'),
      dequeueMessage: vi.fn(async () => makeQueueEntry()),
      ...overrides,
    });

  test('a resumed queue starts an agent that has ended', async () => {
    const ctx = queued();
    await queueRunHandler.action({ threadId: 't-1', sendNow: false }, ctx);
    expect(ctx.startAgent).toHaveBeenCalledTimes(1);
  });

  test('a resumed queue waits for the answer to a question', async () => {
    const ctx = queued({ getThread: threadIn('waiting') });
    await queueRunHandler.action({ threadId: 't-1', sendNow: false }, ctx);
    expect(ctx.dequeueMessage).not.toHaveBeenCalled();
  });

  test('a message sent now does not wait for a background command', async () => {
    const ctx = queued({
      hasRunningJob: vi.fn(async () => true),
      peekMessage: vi.fn(async () => makeQueueEntry({ sendNow: 1, queuePaused: true })),
    });
    await queueRunHandler.action({ threadId: 't-1', sendNow: true }, ctx);
    expect(ctx.startAgent).toHaveBeenCalledTimes(1);
  });

  test('one the stopped turn already sent does not send the next message too', async () => {
    const ctx = queued({ peekMessage: vi.fn(async () => makeQueueEntry({ sendNow: 0 })) });
    await queueRunHandler.action({ threadId: 't-1', sendNow: true }, ctx);
    expect(ctx.dequeueMessage).not.toHaveBeenCalled();
  });
});
