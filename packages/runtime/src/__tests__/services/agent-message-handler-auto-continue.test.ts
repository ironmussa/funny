import { afterEach, describe, expect, test, vi } from 'bun:test';

import type { CLIMessage } from '@funny/core/agents';

import { registerHeldRunPort } from '../../services/agent-job-manager.js';
import { AgentMessageHandler } from '../../services/agent-message-handler.js';
import { AgentStateTracker } from '../../services/agent-state.js';
import { resetServices, setServices } from '../../services/service-registry.js';
import { threadEventBus } from '../../services/thread-event-bus.js';
import {
  buildThreadRecord,
  createServiceProviderFake,
  createThreadManagerFake,
} from '../helpers/builders.js';

const THREAD_ID = 'thread-bg-job';

const busEvents: string[] = [];
const onCompleted = () => busEvents.push('agent:completed');
const onTurnEnded = () => busEvents.push('agent:turn-ended');
threadEventBus.on('agent:completed', onCompleted);
threadEventBus.on('agent:turn-ended', onTurnEnded);

afterEach(() => {
  resetServices();
  registerHeldRunPort(null);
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
  const threadManager = createThreadManagerFake({
    getThread: vi.fn(async () =>
      buildThreadRecord({
        id: THREAD_ID,
        userId: 'user-1',
        projectId: 'proj-1',
        status: 'running',
        stage: 'in_progress',
      }),
    ),
    updateThread,
  });
  const handler = new AgentMessageHandler(state, threadManager, wsBroker, () => undefined);
  const result = () => emitted.find((e) => e.type === 'agent:result');
  /** The thread fields written by the turn's end, merged. */
  const written = () => Object.assign({}, ...updateThread.mock.calls.map(([, updates]) => updates));
  return { handler, state, result, written };
}

type RunningJob = { threadId: string; kind?: 'command' | 'service' | 'agent_task' };

function withRunningJobs(
  jobs: RunningJob[] | (() => Promise<RunningJob[]>),
  nextQueued: { queuePaused: boolean; sendNow: number } | null = null,
): void {
  const list = typeof jobs === 'function' ? jobs : async () => jobs;
  setServices(
    createServiceProviderFake({
      messageQueue: { peek: vi.fn(async () => nextQueued) },
      jobs: {
        listRunningJobs: vi.fn(async () =>
          (await list()).map((job, i) => ({ id: `job-${i}`, status: 'running', ...job })),
        ) as any,
      },
    }),
  );
}

const successResult: CLIMessage = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  duration_ms: 10,
  num_turns: 1,
  result: 'started the job',
  total_cost_usd: 0.01,
  session_id: 'sess-1',
};

describe('AgentMessageHandler: a turn that ends while a command of the thread runs', () => {
  test('keeps the thread running and ends the turn, not the run', async () => {
    withRunningJobs([{ threadId: THREAD_ID }]);
    const { handler, result, written } = makeHandler();

    await handler.handle(THREAD_ID, successResult);

    expect(result()?.data.status).toBe('running');
    expect(result()?.data.held).toBe(true);
    expect(result()?.data.continuesAutomatically).toBeUndefined();
    // Cost only: no status, no completedAt, no stage move.
    expect(written()).toEqual({ cost: 0.01 });
    expect(busEvents).toEqual(['agent:turn-ended']);
  });

  test('a service does not hold the thread', async () => {
    withRunningJobs([{ threadId: THREAD_ID, kind: 'service' }]);
    const { handler, result, written } = makeHandler();

    await handler.handle(THREAD_ID, successResult);

    expect(result()?.data.status).toBe('completed');
    expect(result()?.data.held).toBeUndefined();
    expect(written().status).toBe('completed');
    expect(written().completedAt).toEqual(expect.any(String));
    expect(written().stage).toBe('review');
    expect(busEvents).toEqual(['agent:completed']);
  });

  // The agent CLI's own background task: its process waited for it before the
  // result, so it ended with this run and nothing of funny's follows it.
  test('an agent task does not hold the thread', async () => {
    withRunningJobs([{ threadId: THREAD_ID, kind: 'agent_task' }]);
    const { handler, result, written } = makeHandler();

    await handler.handle(THREAD_ID, successResult);

    expect(result()?.data.held).toBeUndefined();
    expect(written().status).toBe('completed');
    expect(busEvents).toEqual(['agent:completed']);
  });

  test("another thread's command does not hold it", async () => {
    withRunningJobs([{ threadId: 'other-thread' }]);
    const { handler, result } = makeHandler();

    await handler.handle(THREAD_ID, successResult);

    expect(result()?.data.status).toBe('completed');
    expect(result()?.data.continuesAutomatically).toBeUndefined();
    expect(busEvents).toEqual(['agent:completed']);
  });

  test('a turn that ends waiting on the user is waiting', async () => {
    withRunningJobs([{ threadId: THREAD_ID }]);
    const { handler, state, result, written } = makeHandler();
    state.pendingUserInput.set(THREAD_ID, 'question');

    await handler.handle(THREAD_ID, successResult);

    expect(result()?.data.status).toBe('waiting');
    expect(result()?.data.held).toBeUndefined();
    expect(written().status).toBe('waiting');
  });

  test('a turn that fails is failed', async () => {
    withRunningJobs([{ threadId: THREAD_ID }]);
    const { handler, result, written } = makeHandler();

    await handler.handle(THREAD_ID, {
      ...successResult,
      subtype: 'error_during_execution',
      is_error: true,
    } as CLIMessage);

    expect(result()?.data.status).toBe('failed');
    expect(written().status).toBe('failed');
    expect(busEvents).toEqual(['agent:completed']);
  });

  test('a failed lookup of the commands ends the run as before', async () => {
    withRunningJobs(async () => {
      throw new Error('data channel down');
    });
    const { handler, result, written } = makeHandler();

    await handler.handle(THREAD_ID, successResult);

    expect(result()?.data.status).toBe('completed');
    expect(written().status).toBe('completed');
  });

  test('the run that follows a held turn ends once', async () => {
    let commands: RunningJob[] = [{ threadId: THREAD_ID }];
    withRunningJobs(async () => commands);
    const { handler, state, result } = makeHandler();

    await handler.handle(THREAD_ID, successResult);
    expect(busEvents).toEqual(['agent:turn-ended']);

    // The command ended and woke the agent: a new start, whose turn ends with no command.
    commands = [];
    state.clearRunState(THREAD_ID);
    await handler.handle(THREAD_ID, successResult);

    expect(busEvents).toEqual(['agent:turn-ended', 'agent:completed']);
    expect(result()?.data.status).toBe('running');
  });

  test('a command cancelled as the turn ends does not leave the thread running', async () => {
    // Held when the turn's end looks, gone right after.
    let looks = 0;
    withRunningJobs(async () => (looks++ === 0 ? [{ threadId: THREAD_ID }] : []));
    const complete = vi.fn(async () => true);
    registerHeldRunPort({ isTurnOpen: () => false, complete });
    const { handler, result } = makeHandler();

    await handler.handle(THREAD_ID, successResult);

    expect(result()?.data.held).toBe(true);
    expect(complete).toHaveBeenCalledWith(THREAD_ID);
  });

  test('a command that still holds is not settled by the turn that ended', async () => {
    withRunningJobs([{ threadId: THREAD_ID }]);
    const complete = vi.fn(async () => true);
    registerHeldRunPort({ isTurnOpen: () => false, complete });
    const { handler } = makeHandler();

    await handler.handle(THREAD_ID, successResult);

    expect(complete).not.toHaveBeenCalled();
  });
});

describe('AgentMessageHandler: a turn after which a queued follow-up is next', () => {
  test('marks the result so clients do not announce the run as finished', async () => {
    withRunningJobs([], { queuePaused: false, sendNow: 0 });
    const { handler, result } = makeHandler();

    await handler.handle(THREAD_ID, successResult);

    expect(result()?.data.status).toBe('completed');
    expect(result()?.data.continuesAutomatically).toBe(true);
  });

  test('a paused queue is not next: the run is over', async () => {
    withRunningJobs([], { queuePaused: true, sendNow: 0 });
    const { handler, result } = makeHandler();

    await handler.handle(THREAD_ID, successResult);

    expect(result()?.data.continuesAutomatically).toBeUndefined();
  });
});
