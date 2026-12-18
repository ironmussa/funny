import { afterEach, beforeEach, describe, expect, test, vi } from 'bun:test';

import type { CLIMessage } from '@funny/core/agents';
import { AUTO_CONTINUE_MESSAGE_AUTHOR } from '@funny/shared';
import { errAsync, okAsync } from 'neverthrow';

import { AgentMessageHandler } from '../../services/agent-message-handler.js';
import {
  AUTO_CONTINUE_PROMPT,
  MAX_AUTO_CONTINUES,
  forgetMaxTurnsContinuation,
} from '../../services/agent-message-handler/max-turns-continuation.js';
import { registerAgentRunnerControl } from '../../services/agent-runner-control.js';
import { AgentStateTracker } from '../../services/agent-state.js';
import { resetServices, setServices } from '../../services/service-registry.js';
import { threadEventBus } from '../../services/thread-event-bus.js';
import {
  buildThreadRecord,
  createServiceProviderFake,
  createThreadManagerFake,
} from '../helpers/builders.js';

const THREAD_ID = 'thread-max-turns';

const busEvents: string[] = [];
threadEventBus.on('agent:completed', () => busEvents.push('agent:completed'));
threadEventBus.on('agent:turn-ended', () => busEvents.push('agent:turn-ended'));

let startAgent: ReturnType<typeof vi.fn>;

beforeEach(() => {
  startAgent = vi.fn(() => okAsync(undefined));
  // SAFETY: the handler only calls startAgent; the rest of the control is unused here.
  registerAgentRunnerControl({ startAgent } as any);
  setServices(
    createServiceProviderFake({
      messageQueue: { queueCount: vi.fn(async () => 0) },
      jobs: { listRunningJobs: vi.fn(async () => []) as any },
    }),
  );
});

afterEach(() => {
  resetServices();
  forgetMaxTurnsContinuation(THREAD_ID);
  busEvents.length = 0;
});

function makeHandler() {
  const state = new AgentStateTracker();
  state.threadUserIds.set(THREAD_ID, 'user-1');
  const emitted: Array<{ type: string; data: any }> = [];
  const wsBroker = {
    emit: vi.fn(),
    emitToUser: vi.fn((_userId: string, event: any) => {
      emitted.push({ type: event.type, data: event.data });
    }),
  };
  const updateThread = vi.fn(async (_id: string, _updates: Record<string, unknown>) => undefined);
  const insertMessage = vi.fn(() => 'message-1');
  const threadManager = createThreadManagerFake({
    getThread: vi.fn(async () =>
      buildThreadRecord({
        id: THREAD_ID,
        userId: 'user-1',
        projectId: 'proj-1',
        mode: 'worktree',
        worktreePath: '/worktrees/max-turns',
        status: 'running',
        stage: 'in_progress',
      }),
    ),
    updateThread,
    insertMessage,
  });
  // A thread of a project: its worktree is where the agent continues.
  const handler = new AgentMessageHandler(state, threadManager, wsBroker, () => ({
    path: '/projects/proj-1',
  }));
  const results = () => emitted.flatMap((e) => (e.type === 'agent:result' ? [e.data] : []));
  const written = () => Object.assign({}, ...updateThread.mock.calls.map(([, updates]) => updates));
  return { handler, state, results, written, insertMessage };
}

const maxTurnsResult = {
  type: 'result',
  subtype: 'error_max_turns',
  is_error: true,
  duration_ms: 10,
  num_turns: 200,
  total_cost_usd: 0.5,
  session_id: 'sess-1',
} as CLIMessage;

describe('AgentMessageHandler: a turn that reaches the maximum number of turns', () => {
  test('continues the session on its own and keeps the thread running', async () => {
    const { handler, results, written, insertMessage } = makeHandler();

    await handler.handle(THREAD_ID, maxTurnsResult);

    expect(results()).toHaveLength(1);
    expect(results()[0].status).toBe('running');
    expect(results()[0].held).toBe(true);
    // Not a failure: no status, no completedAt, no stage move.
    expect(written()).toEqual({ cost: 0.5 });
    expect(busEvents).toEqual(['agent:turn-ended']);
    expect(insertMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        author: AUTO_CONTINUE_MESSAGE_AUTHOR,
        content: AUTO_CONTINUE_PROMPT,
      }),
    );
    expect(startAgent).toHaveBeenCalledTimes(1);
    const [threadId, prompt, cwd] = startAgent.mock.calls[0];
    expect([threadId, prompt, cwd]).toEqual([
      THREAD_ID,
      AUTO_CONTINUE_PROMPT,
      '/worktrees/max-turns',
    ]);
    // skipMessageInsert: the marked message is the turn's prompt.
    expect(startAgent.mock.calls[0][10]).toBe(true);
  });

  test(`fails after ${MAX_AUTO_CONTINUES} continuations in a row`, async () => {
    const { handler, state, results, written } = makeHandler();

    for (let i = 0; i < MAX_AUTO_CONTINUES; i++) {
      await handler.handle(THREAD_ID, maxTurnsResult);
      state.clearRunState(THREAD_ID);
    }
    expect(startAgent).toHaveBeenCalledTimes(MAX_AUTO_CONTINUES);

    await handler.handle(THREAD_ID, maxTurnsResult);

    expect(startAgent).toHaveBeenCalledTimes(MAX_AUTO_CONTINUES);
    expect(results().at(-1)?.status).toBe('failed');
    expect(written().status).toBe('failed');
    expect(busEvents.at(-1)).toBe('agent:completed');
  });

  test('a turn that ends otherwise starts the count again', async () => {
    const { handler, state } = makeHandler();

    for (let i = 0; i < MAX_AUTO_CONTINUES; i++) {
      await handler.handle(THREAD_ID, maxTurnsResult);
      state.clearRunState(THREAD_ID);
    }
    await handler.handle(THREAD_ID, {
      ...maxTurnsResult,
      subtype: 'success',
      is_error: false,
    } as CLIMessage);
    state.clearRunState(THREAD_ID);
    await handler.handle(THREAD_ID, maxTurnsResult);

    expect(startAgent).toHaveBeenCalledTimes(MAX_AUTO_CONTINUES + 1);
  });

  test('a continuation that cannot start fails the run as before', async () => {
    startAgent.mockImplementation(() =>
      errAsync({ type: 'INTERNAL', message: 'runner busy' } as any),
    );
    const { handler, results, written } = makeHandler();

    await handler.handle(THREAD_ID, maxTurnsResult);

    expect(results().at(-1)?.status).toBe('failed');
    expect(written().status).toBe('failed');
    expect(busEvents.at(-1)).toBe('agent:completed');
  });

  test('a turn limit while a question waits for the user is not continued', async () => {
    const { handler, state, results } = makeHandler();
    state.pendingUserInput.set(THREAD_ID, 'question');

    await handler.handle(THREAD_ID, maxTurnsResult);

    expect(startAgent).not.toHaveBeenCalled();
    expect(results()[0].status).toBe('waiting');
  });
});
