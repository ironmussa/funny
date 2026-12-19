/**
 * Regression: bug 3b — `agent:completed` must only fire once per agent run.
 *
 * Multiple emission paths can resolve the same run (the SDK result handler,
 * agent:stopped, agent:error, agent:unexpected-exit). Without deduplication,
 * the queue handler dequeues the next follow-up message twice — the user sees
 * a queued message fire twice or fire before the agent finished.
 *
 * The guard lives in `AgentEventRouter.emitAgentCompleted` and uses
 * `AgentStateTracker.completedEmitted` so it survives across the two
 * different emission paths. `clearRunState` resets the flag so subsequent
 * runs for the same thread emit normally.
 */

import { describe, test, expect, vi, beforeEach, afterEach, mock } from 'bun:test';

import { waitFor } from '@funny/test-kit';

import {
  AgentEventRouter,
  recoveryReasonAfterFailure,
  recoveryReasonUpdate,
} from '../../services/agent-event-router.js';
import { AgentStateTracker } from '../../services/agent-state.js';
import { threadEventBus, type AgentCompletedEvent } from '../../services/thread-event-bus.js';
import { createOrchestrator, createMessageHandler } from '../helpers/builders-handlers.js';
import {
  buildThreadRecord,
  createThreadManagerFake,
  createWsBrokerFake,
} from '../helpers/builders.js';

// ── Mocks ────────────────────────────────────────────────────────

mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({
    projects: { getProject: vi.fn(async () => ({ id: 'p-1', path: '/tmp/proj' })) },
  }),
}));

function makeRouter(state: AgentStateTracker): AgentEventRouter {
  // The constructor calls subscribeOrchestrator / subscribeEventBus —
  // provide minimal mocks that satisfy those.
  const threadManager = createThreadManagerFake({
    getThreadWithMessages: vi.fn(async () => null),
  });
  const wsBroker = createWsBrokerFake();
  return new AgentEventRouter(
    createOrchestrator(),
    state,
    createMessageHandler(state),
    threadManager,
    wsBroker,
  );
}

function makeRecoveryRouter(state: AgentStateTracker) {
  const threadManager = {
    ...createThreadManagerFake(),
    getThread: vi.fn(async () =>
      buildThreadRecord({ id: 't-1', projectId: 'p-1', userId: 'u-1', status: 'waiting', cost: 0 }),
    ),
    updateThread: vi.fn(async (_id: string, _fields: Record<string, unknown>) => undefined),
    expirePendingPermissionRequest: vi.fn(async (_requestId: string) => undefined),
    getThreadWithMessages: vi.fn(async () => null),
  };
  const wsBroker = createWsBrokerFake();
  return {
    router: new AgentEventRouter(
      createOrchestrator(),
      state,
      createMessageHandler(state),
      threadManager,
      wsBroker,
    ),
    threadManager,
    wsBroker,
  };
}

// ── Tests ────────────────────────────────────────────────────────

describe('AgentEventRouter.emitAgentCompleted — idempotency (bug 3b)', () => {
  let state: AgentStateTracker;
  let router: AgentEventRouter;
  let handler: (event: AgentCompletedEvent) => void;

  beforeEach(() => {
    state = new AgentStateTracker();
    router = makeRouter(state);
    handler = vi.fn<(event: AgentCompletedEvent) => void>();
    threadEventBus.on('agent:completed', handler);
  });

  afterEach(() => {
    threadEventBus.off('agent:completed', handler);
    router.destroy();
  });

  test('emits once on first call', async () => {
    await router.emitAgentCompleted('t-1', { projectId: 'p-1', userId: 'u-1' }, 'completed');
    expect(handler).toHaveBeenCalledTimes(1);
    expect(state.completedEmitted.has('t-1')).toBe(true);
  });

  test('suppresses a second emission for the same run', async () => {
    // Simulate the SDK result path firing first…
    await router.emitAgentCompleted('t-1', { projectId: 'p-1', userId: 'u-1' }, 'completed');
    // …then a stop / failure path racing in. The second emit must be a no-op
    // so the queue handler doesn't dequeue the next follow-up twice.
    await router.emitAgentCompleted('t-1', { projectId: 'p-1', userId: 'u-1' }, 'stopped');
    expect(handler).toHaveBeenCalledTimes(1);
  });

  test('different threads do not block each other', async () => {
    await router.emitAgentCompleted('t-1', { projectId: 'p-1', userId: 'u-1' }, 'completed');
    await router.emitAgentCompleted('t-2', { projectId: 'p-1', userId: 'u-1' }, 'completed');
    expect(handler).toHaveBeenCalledTimes(2);
  });

  test('clearRunState lets the next run emit again', async () => {
    await router.emitAgentCompleted('t-1', { projectId: 'p-1', userId: 'u-1' }, 'completed');
    expect(handler).toHaveBeenCalledTimes(1);

    // Simulate startAgent for a follow-up: clears completedEmitted for t-1.
    state.clearRunState('t-1');

    await router.emitAgentCompleted('t-1', { projectId: 'p-1', userId: 'u-1' }, 'completed');
    expect(handler).toHaveBeenCalledTimes(2);
  });
});

describe('AgentEventRouter — lost structured permission recovery', () => {
  test('expires the request and leaves the thread in recovery waiting state when the process exits', async () => {
    const state = new AgentStateTracker();
    state.structuredPermissionRequests.set('t-1', {
      requestId: 'request-1',
      threadId: 't-1',
      runId: 'run-1',
      transport: 'codex-acp',
      toolCallId: 'tool-1',
      toolName: 'Bash',
      canAlwaysAllow: true,
      canDeny: true,
      requestedAt: '2026-07-13T00:00:00.000Z',
    });
    const { router, threadManager, wsBroker } = makeRecoveryRouter(state);

    try {
      await router['handleAgentFailure']('t-1', 'ACP process exited');

      expect(threadManager.expirePendingPermissionRequest).toHaveBeenCalledWith('request-1');
      expect(threadManager.updateThread).toHaveBeenCalledWith(
        't-1',
        expect.objectContaining({
          status: 'waiting',
          contextRecoveryReason: 'permission-request-expired',
        }),
      );
      expect(wsBroker.emitToUser).toHaveBeenCalledWith(
        'u-1',
        expect.objectContaining({
          type: 'agent:status',
          data: expect.objectContaining({
            status: 'waiting',
            permissionRecoveryReason: 'runner_lost',
          }),
        }),
      );
    } finally {
      router.destroy();
    }
  });
});

describe('AgentEventRouter — a failed run keeps a pending context recovery', () => {
  test('a thread moved to a worktree still rebuilds its conversation after the run fails', async () => {
    const state = new AgentStateTracker();
    const { router, threadManager } = makeRecoveryRouter(state);
    threadManager.getThread.mockResolvedValue(
      buildThreadRecord({
        id: 't-1',
        projectId: 'p-1',
        userId: 'u-1',
        status: 'running',
        cost: 0,
        contextRecoveryReason: 'worktree-convert',
      }),
    );
    try {
      await router['handleAgentFailure']('t-1', 'process crashed');
      // Left in place: the failure does not write the reason back.
      const update = threadManager.updateThread.mock.calls.find(
        ([, fields]: [string, Record<string, unknown>]) => fields.status === 'failed',
      )?.[1];
      expect(update).toBeDefined();
      expect(update).not.toHaveProperty('contextRecoveryReason');
    } finally {
      router.destroy();
    }
  });

  test('a failure does not undo a reason set after it read the thread', async () => {
    // A failed resume clears the session and sets `stale-session` while the
    // failure handler already holds the thread read before it. Writing that
    // read's null back made the next start a fresh agent with no history.
    const state = new AgentStateTracker();
    const { router, threadManager } = makeRecoveryRouter(state);
    threadManager.getThread.mockResolvedValue(
      buildThreadRecord({
        id: 't-1',
        projectId: 'p-1',
        userId: 'u-1',
        status: 'running',
        cost: 0,
        contextRecoveryReason: null,
      }),
    );
    try {
      await router['handleAgentFailure']('t-1', 'Claude Code native binary not found');
      for (const [, fields] of threadManager.updateThread.mock.calls) {
        expect(fields).not.toHaveProperty('contextRecoveryReason');
      }
    } finally {
      router.destroy();
    }
  });

  test('the update a failure writes changes the reason only when it must', () => {
    expect(recoveryReasonUpdate('stale-session', false)).toEqual({});
    expect(recoveryReasonUpdate(null, false)).toEqual({});
    expect(recoveryReasonUpdate(undefined, false)).toEqual({});
    expect(recoveryReasonUpdate('permission-request-expired', false)).toEqual({
      contextRecoveryReason: null,
    });
    expect(recoveryReasonUpdate(null, true)).toEqual({
      contextRecoveryReason: 'permission-request-expired',
    });
  });

  test('the reason a failure leaves', () => {
    expect(recoveryReasonAfterFailure('worktree-convert', false)).toBe('worktree-convert');
    expect(recoveryReasonAfterFailure('stale-session', false)).toBe('stale-session');
    expect(recoveryReasonAfterFailure(null, false)).toBeNull();
    // The marker of an earlier lost permission does not outlive the next failure.
    expect(recoveryReasonAfterFailure('permission-request-expired', false)).toBeNull();
    expect(recoveryReasonAfterFailure('worktree-convert', true)).toBe('permission-request-expired');
  });
});

describe('AgentEventRouter — changed-files summary on runs that end without a result', () => {
  function makeEndingRouter() {
    const orchestrator = createOrchestrator();
    const state = new AgentStateTracker();
    const messageHandler = createMessageHandler(state);
    const persistChangedFilesSummary = vi
      .spyOn(messageHandler, 'persistChangedFilesSummary')
      .mockResolvedValue(undefined);
    const threadManager = createThreadManagerFake({
      getThread: vi.fn(async () =>
        buildThreadRecord({
          id: 't-1',
          projectId: 'p-1',
          userId: 'u-1',
          status: 'running',
          cost: 0,
        }),
      ),
      updateThread: vi.fn(async (_id: string, _fields: Record<string, unknown>) => undefined),
      getThreadWithMessages: vi.fn(async () => null),
    });
    const router = new AgentEventRouter(
      orchestrator,
      state,
      messageHandler,
      threadManager,
      createWsBrokerFake(),
    );
    return { router, orchestrator, messageHandler: { persistChangedFilesSummary } };
  }

  test('persists the summary when the run fails', async () => {
    const { router, messageHandler } = makeEndingRouter();
    try {
      await router['handleAgentFailure']('t-1', 'process crashed');
      expect(messageHandler.persistChangedFilesSummary).toHaveBeenCalledWith('t-1');
    } finally {
      router.destroy();
    }
  });

  test('persists the summary when the user stops the run', async () => {
    const { router, orchestrator, messageHandler } = makeEndingRouter();
    try {
      orchestrator.emit('agent:stopped', 't-1');
      await waitFor(() =>
        expect(messageHandler.persistChangedFilesSummary).toHaveBeenCalledWith('t-1'),
      );
    } finally {
      router.destroy();
    }
  });
});

describe('AgentEventRouter: a thread a command held (thread-running-while-command-holds)', () => {
  function makeHeldRouter(status: string) {
    const orchestrator = createOrchestrator();
    const state = new AgentStateTracker();
    const messageHandler = createMessageHandler(state);
    const persistChangedFilesSummary = vi
      .spyOn(messageHandler, 'persistChangedFilesSummary')
      .mockResolvedValue(undefined);
    const updateThread = vi.fn(async (_id: string, _updates: Record<string, unknown>) => undefined);
    const threadManager = createThreadManagerFake({
      getThread: vi.fn(async () =>
        buildThreadRecord({
          id: 't-1',
          projectId: 'p-1',
          userId: 'u-1',
          status,
          stage: 'in_progress',
          cost: 0,
        }),
      ),
      updateThread,
      getThreadWithMessages: vi.fn(async () => null),
    });
    const wsBroker = createWsBrokerFake();
    const router = new AgentEventRouter(
      orchestrator,
      state,
      messageHandler,
      threadManager,
      wsBroker,
    );
    const completed: AgentCompletedEvent[] = [];
    const onCompleted = (event: AgentCompletedEvent) => completed.push(event);
    threadEventBus.on('agent:completed', onCompleted);
    return {
      router,
      orchestrator,
      wsBroker,
      persistChangedFilesSummary,
      completed,
      written: () => Object.assign({}, ...updateThread.mock.calls.map(([, updates]) => updates)),
      destroy: () => {
        threadEventBus.off('agent:completed', onCompleted);
        router.destroy();
      },
    };
  }

  test('ends as completed, with the effects of a finished run, once', async () => {
    const held = makeHeldRouter('running');
    try {
      expect(await held.router.completeHeldRun('t-1')).toBe(true);

      expect(held.written()).toMatchObject({ status: 'completed', stage: 'review' });
      expect(held.written().completedAt).toEqual(expect.any(String));
      expect(held.persistChangedFilesSummary).toHaveBeenCalledWith('t-1');
      expect(held.completed.map((event) => event.status)).toEqual(['completed']);
      // Told as a status change, never as a result: nothing announces "finished".
      const types = held.wsBroker.emitToUser.mock.calls.map(([, event]) => event.type);
      expect(types).toContain('agent:status');
      expect(types).not.toContain('agent:result');
    } finally {
      held.destroy();
    }
  });

  test('leaves a thread that is not running as it is', async () => {
    const held = makeHeldRouter('stopped');
    try {
      expect(await held.router.completeHeldRun('t-1')).toBe(false);

      expect(held.written()).toEqual({});
      expect(held.completed).toEqual([]);
    } finally {
      held.destroy();
    }
  });

  test('Stop with no agent process (only the command runs) ends it as stopped', async () => {
    const held = makeHeldRouter('running');
    try {
      held.orchestrator.emit('agent:stopped', 't-1');

      await waitFor(() => expect(held.completed.map((event) => event.status)).toEqual(['stopped']));
      expect(held.written().status).toBe('stopped');
      expect(held.written().completedAt).toEqual(expect.any(String));
    } finally {
      held.destroy();
    }
  });
});

describe('AgentEventRouter — runner shutdown interrupts, it does not fail', () => {
  test('a running thread becomes interrupted, with no error event', async () => {
    const state = new AgentStateTracker();
    const { router, threadManager, wsBroker } = makeRecoveryRouter(state);
    threadManager.getThread.mockResolvedValue(
      buildThreadRecord({ id: 't-1', projectId: 'p-1', userId: 'u-1', status: 'running', cost: 0 }),
    );
    try {
      await router.interruptForShutdown('t-1');
      expect(threadManager.updateThread).toHaveBeenCalledWith(
        't-1',
        expect.objectContaining({ status: 'interrupted' }),
      );
      expect(wsBroker.emitToUser).toHaveBeenCalledWith(
        'u-1',
        expect.objectContaining({
          type: 'agent:status',
          data: expect.objectContaining({ status: 'interrupted' }),
        }),
      );
      expect(wsBroker.emitToUser).not.toHaveBeenCalledWith(
        'u-1',
        expect.objectContaining({ type: 'agent:error' }),
      );
    } finally {
      router.destroy();
    }
  });

  test('a thread already finished is left as it is', async () => {
    const state = new AgentStateTracker();
    const { router, threadManager } = makeRecoveryRouter(state);
    threadManager.getThread.mockResolvedValue(
      buildThreadRecord({
        id: 't-1',
        projectId: 'p-1',
        userId: 'u-1',
        status: 'completed',
        cost: 0,
      }),
    );
    try {
      await router.interruptForShutdown('t-1');
      expect(threadManager.updateThread).not.toHaveBeenCalled();
    } finally {
      router.destroy();
    }
  });
});

// Stop, then the corrected instruction within a second: the stop handler was
// still awaiting the thread when the follow-up's start cleared the run state,
// so its `stopped` overwrote the new run's `running` and its `agent:completed`
// took the new run's (the real completion was suppressed as a duplicate).
describe('AgentEventRouter: the end of a run a newer run replaced', () => {
  function makeRacingRouter() {
    const orchestrator = createOrchestrator();
    const state = new AgentStateTracker();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const threadManager = createThreadManagerFake({
      getThread: vi.fn(async () => {
        await gate;
        return buildThreadRecord({
          id: 't-1',
          projectId: 'p-1',
          userId: 'u-1',
          status: 'running',
          cost: 0,
        });
      }),
      updateThread: vi.fn(async (_id: string, _fields: Record<string, unknown>) => undefined),
      getThreadWithMessages: vi.fn(async () => null),
    });
    const router = new AgentEventRouter(
      orchestrator,
      state,
      createMessageHandler(state),
      threadManager,
      createWsBrokerFake(),
    );
    const completed = vi.fn<(event: AgentCompletedEvent) => void>();
    threadEventBus.on('agent:completed', completed);
    const done = () => {
      threadEventBus.off('agent:completed', completed);
      router.destroy();
    };
    return { router, orchestrator, state, threadManager, completed, release, done };
  }

  test("a late stop writes neither the new run's status nor its completion", async () => {
    const h = makeRacingRouter();
    try {
      h.orchestrator.emit('agent:stopped', 't-1');
      // The follow-up's start begins the next run while the stop handler waits.
      h.state.clearRunState('t-1');
      h.release();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(h.threadManager.updateThread).not.toHaveBeenCalled();
      expect(h.completed).not.toHaveBeenCalled();
      // The new run's own completion is not suppressed.
      await h.router.emitAgentCompleted('t-1', { projectId: 'p-1', userId: 'u-1' }, 'completed');
      expect(h.completed).toHaveBeenCalledTimes(1);
      expect(h.completed.mock.calls[0]![0].status).toBe('completed');
    } finally {
      h.done();
    }
  });

  test('a late failure of the old run does not fail the new one', async () => {
    const h = makeRacingRouter();
    try {
      const failing = h.router['handleAgentFailure']('t-1', 'old process crashed');
      h.state.clearRunState('t-1');
      h.release();
      await failing;
      expect(h.threadManager.updateThread).not.toHaveBeenCalled();
      expect(h.completed).not.toHaveBeenCalled();
    } finally {
      h.done();
    }
  });

  test('a stop of the current run still ends it', async () => {
    const h = makeRacingRouter();
    try {
      h.orchestrator.emit('agent:stopped', 't-1');
      h.release();
      await waitFor(() => expect(h.completed).toHaveBeenCalledTimes(1));
      expect(h.threadManager.updateThread).toHaveBeenCalledWith(
        't-1',
        expect.objectContaining({ status: 'stopped' }),
      );
    } finally {
      h.done();
    }
  });
});

// CodeRabbit on PR #666: the run a stop or failure ends was checked before
// some of its awaits only, so a follow-up that started during the kill, the
// status write or the changed-files summary still lost its status or its
// completion to the run that ended.
describe('AgentEventRouter: a newer run that starts during the end of the old one', () => {
  function makeRouter(gated: 'updateThread' | 'summary') {
    const orchestrator = createOrchestrator();
    const state = new AgentStateTracker();
    const messageHandler = createMessageHandler(state);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let entered!: () => void;
    const reached = new Promise<void>((resolve) => (entered = resolve));
    const pause = async () => {
      entered();
      await gate;
    };
    vi.spyOn(messageHandler, 'persistChangedFilesSummary').mockImplementation(async () => {
      if (gated === 'summary') await pause();
    });
    const threadManager = createThreadManagerFake({
      getThread: vi.fn(async () =>
        buildThreadRecord({
          id: 't-1',
          projectId: 'p-1',
          userId: 'u-1',
          status: 'running',
          cost: 0,
        }),
      ),
      updateThread: vi.fn(async () => {
        if (gated === 'updateThread') await pause();
      }),
      getThreadWithMessages: vi.fn(async () => null),
    });
    const wsBroker = createWsBrokerFake();
    const router = new AgentEventRouter(
      orchestrator,
      state,
      messageHandler,
      threadManager,
      wsBroker,
    );
    const completed = vi.fn<(event: AgentCompletedEvent) => void>();
    threadEventBus.on('agent:completed', completed);
    const wsTypes = () => wsBroker.emitToUser.mock.calls.map(([, event]) => event.type);
    const done = () => {
      threadEventBus.off('agent:completed', completed);
      router.destroy();
    };
    return { router, orchestrator, state, completed, wsTypes, release, reached, done };
  }

  test("a stop's agent:stopped after a follow-up started during the kill ends nothing", async () => {
    const h = makeRouter('updateThread');
    try {
      // The stop notes the run it kills; the follow-up starts while it awaits the kill.
      const run = h.state.noteStopping('t-1');
      h.state.clearRunState('t-1');
      h.orchestrator.emit('agent:stopped', 't-1');
      h.state.endStopping('t-1', run);
      h.release();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(h.wsTypes()).toEqual([]);
      expect(h.completed).not.toHaveBeenCalled();
    } finally {
      h.done();
    }
  });

  test('a stop whose status write is pending when the follow-up starts tells the browser nothing', async () => {
    const h = makeRouter('updateThread');
    try {
      h.orchestrator.emit('agent:stopped', 't-1');
      await h.reached;
      h.state.clearRunState('t-1');
      h.release();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(h.wsTypes()).toEqual([]);
      expect(h.completed).not.toHaveBeenCalled();
    } finally {
      h.done();
    }
  });

  test('a failure whose status write is pending when the follow-up starts tells the browser nothing', async () => {
    const h = makeRouter('updateThread');
    try {
      const failing = h.router['handleAgentFailure']('t-1', 'old process crashed');
      await h.reached;
      h.state.clearRunState('t-1');
      h.release();
      await failing;
      expect(h.wsTypes()).toEqual([]);
      expect(h.completed).not.toHaveBeenCalled();
    } finally {
      h.done();
    }
  });

  test("a failure whose summary is pending when the follow-up starts leaves the new run's completion", async () => {
    const h = makeRouter('summary');
    try {
      const failing = h.router['handleAgentFailure']('t-1', 'old process crashed');
      await h.reached;
      h.state.clearRunState('t-1');
      h.release();
      await failing;
      expect(h.completed).not.toHaveBeenCalled();
      // The new run completes normally, once.
      await h.router.emitAgentCompleted('t-1', { projectId: 'p-1', userId: 'u-1' }, 'completed');
      expect(h.completed).toHaveBeenCalledTimes(1);
      expect(h.completed.mock.calls[0]![0].status).toBe('completed');
    } finally {
      h.done();
    }
  });
});
