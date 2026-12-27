/**
 * A runner that starts before its server still resumes the threads its restart
 * interrupted, once each, and never touches the ones it already works on (#818).
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { okAsync } from 'neverthrow';

import { registerAgentRunnerControl } from '../../services/agent-runner-control.js';
import { configureRemoteDataTransport } from '../../services/remote-data-channel.js';
import {
  remoteGetThread,
  remoteInsertMessage,
  remoteUpdateThread,
} from '../../services/remote-thread-data-client.js';
import { resetServices, setServices } from '../../services/service-registry.js';
import { startStartupRecovery, type StartupRecovery } from '../../services/startup-recovery.js';
import { createServiceProviderFake } from '../helpers/builders.js';

const STALE = 'data:mark_and_list_stale_threads';
const timedOut = (type: string) => new Error(`Data request timed out (${type})`);

interface StaleRequest {
  listOnly?: boolean;
  threadIds?: string[];
}

/** The server's side: thread rows, and what it does with a stale-thread request. */
function createServer(statuses: Record<string, string>, { old = false } = {}) {
  const status = new Map(Object.entries(statuses));
  const staleRequests: StaleRequest[] = [];
  /** Called for each stale request, after it took effect: throw to lose the answer. */
  let onStale: (nth: number) => void | Promise<void> = () => {};

  const answerStale = async (input: StaleRequest) => {
    staleRequests.push(input);
    const nth = staleRequests.length;
    const named = old ? undefined : input.threadIds;
    const stale = [...status.keys()].filter(
      (id) => status.get(id) === 'running' && (!named || named.includes(id)),
    );
    const mark = old || !input.listOnly;
    if (mark) for (const id of stale) status.set(id, 'interrupted');
    await onStale(nth);
    const threads = stale.map((id) => ({ id }));
    return old ? { threads } : { threads, marked: mark };
  };

  configureRemoteDataTransport({
    async request(type, body) {
      const input: any = body;
      if (type === STALE) return answerStale(input);
      if (type === 'data:get_thread') {
        const id = input.threadId;
        return {
          thread: { id, status: status.get(id), worktreePath: `/wt/${id}`, sessionId: `s-${id}` },
        };
      }
      if (type === 'data:update_thread') {
        const { threadId, updates } = input.payload;
        if (updates.status) status.set(threadId, updates.status);
        return {};
      }
      if (type === 'data:insert_message') return { messageId: 'm' };
      throw new Error(`unexpected ${type}`);
    },
  });
  return {
    status,
    staleRequests,
    onStale: (handler: typeof onStale) => {
      onStale = handler;
    },
  };
}

let running: Set<string>;
let started: string[];
let failStart: string | undefined;
let recovery: StartupRecovery | undefined;

beforeEach(() => {
  running = new Set();
  started = [];
  failStart = undefined;
  registerAgentRunnerControl({
    startAgent: (threadId: string) => {
      started.push(threadId);
      if (threadId === failStart) throw new Error('no agent');
      running.add(threadId);
      return okAsync(undefined);
    },
    isAgentRunning: (id: string) => running.has(id),
    isStarting: () => false,
    isTurnOpen: (id: string) => running.has(id),
  } as any);
  setServices(
    createServiceProviderFake({
      threads: {
        getThread: remoteGetThread,
        updateThread: remoteUpdateThread,
        insertMessage: remoteInsertMessage,
      },
    }),
  );
});

afterEach(() => {
  recovery?.stop();
  recovery = undefined;
  configureRemoteDataTransport(null);
  resetServices();
});

const noDelay = () => 0;

describe('interrupted threads at startup', () => {
  test('waits for the server, retries a timed out request and resumes the thread once', async () => {
    const server = createServer({ 't-1': 'running' });
    server.onStale((nth) => {
      if (nth === 1) throw timedOut(STALE);
    });
    const session = Promise.withResolvers<void>();
    recovery = startStartupRecovery(session.promise, noDelay);
    await Bun.sleep(20);
    expect(server.staleRequests).toHaveLength(0);

    session.resolve();
    await recovery.done;
    expect(started).toEqual(['t-1']);
    const sent = server.staleRequests.length;

    // The runner reconnects while the agent works.
    server.status.set('t-1', 'running');
    session.resolve();
    await Bun.sleep(20);
    expect(started).toEqual(['t-1']);
    expect(server.staleRequests).toHaveLength(sent);
    expect(server.status.get('t-1')).toBe('running');
  });

  test('a lost answer to either request loses no thread', async () => {
    const server = createServer({ 't-1': 'running', 't-2': 'running' });
    // 1: list, lost. 2: list. 3: mark, applied but lost. 4: mark again.
    server.onStale((nth) => {
      if (nth === 1 || nth === 3) throw timedOut(STALE);
    });
    recovery = startStartupRecovery(Promise.resolve(), noDelay);
    await recovery.done;

    expect(started).toEqual(['t-1', 't-2']);
    expect(server.staleRequests).toEqual([
      { listOnly: true },
      { listOnly: true },
      { threadIds: ['t-1', 't-2'] },
      { threadIds: ['t-1', 't-2'] },
    ]);
  });

  test('a thread this process already works on is neither marked nor started again', async () => {
    const server = createServer({ 't-busy': 'running', 't-1': 'running' });
    server.onStale((nth) => {
      if (nth === 1) {
        running.add('t-busy');
        throw timedOut(STALE);
      }
    });
    recovery = startStartupRecovery(Promise.resolve(), noDelay);
    await recovery.done;

    expect(started).toEqual(['t-1']);
    expect(server.status.get('t-busy')).toBe('running');
    expect(server.staleRequests.at(-1)).toEqual({ threadIds: ['t-1'] });
  });

  test('a thread whose agent started while it was marked goes back to running', async () => {
    const server = createServer({ 't-1': 'running' });
    server.onStale((nth) => {
      if (nth === 2) running.add('t-1');
    });
    recovery = startStartupRecovery(Promise.resolve(), noDelay);
    await recovery.done;

    expect(started).toEqual([]);
    expect(server.status.get('t-1')).toBe('running');
  });

  test('a server from before listOnly marks everything: the live thread is restored', async () => {
    const server = createServer({ 't-busy': 'running', 't-1': 'running' }, { old: true });
    running.add('t-busy');
    recovery = startStartupRecovery(Promise.resolve(), noDelay);
    await recovery.done;

    expect(server.staleRequests).toHaveLength(1);
    expect(started).toEqual(['t-1']);
    expect(server.status.get('t-busy')).toBe('running');
  });

  test('a thread stopped since it was listed is not resumed', async () => {
    const server = createServer({ 't-1': 'running' });
    server.onStale((nth) => {
      if (nth === 1) server.status.set('t-1', 'stopped');
    });
    recovery = startStartupRecovery(Promise.resolve(), noDelay);
    await recovery.done;
    expect(started).toEqual([]);
  });

  test('a thread that fails to resume does not repeat the job or the others', async () => {
    const server = createServer({ 't-1': 'running', 't-2': 'running', 't-3': 'running' });
    failStart = 't-2';
    recovery = startStartupRecovery(Promise.resolve(), noDelay);
    await recovery.done;

    expect(started).toEqual(['t-1', 't-2', 't-3']);
    expect(server.staleRequests).toHaveLength(2);
  });
});

describe('stopping the startup recovery', () => {
  test('a stop during the wait before a retry ends it', async () => {
    const server = createServer({ 't-1': 'running' });
    const failed = Promise.withResolvers<void>();
    server.onStale(() => {
      throw timedOut(STALE);
    });
    recovery = startStartupRecovery(Promise.resolve(), () => {
      failed.resolve();
      return 30;
    });
    await failed.promise;
    recovery.stop();
    await recovery.done;
    await Bun.sleep(80);
    expect(server.staleRequests).toHaveLength(1);
    expect(started).toEqual([]);
  });

  test('a stop during a request resumes nothing when its answer arrives', async () => {
    const server = createServer({ 't-1': 'running' });
    const asked = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    server.onStale(() => {
      asked.resolve();
      return answer.promise;
    });
    recovery = startStartupRecovery(Promise.resolve(), noDelay);
    await asked.promise;
    recovery.stop();
    answer.resolve();
    await recovery.done;
    await Bun.sleep(20);
    expect(started).toEqual([]);
    expect(server.status.get('t-1')).toBe('running');
  });

  test('a stop before the server was reached sends nothing', async () => {
    const server = createServer({ 't-1': 'running' });
    const session = Promise.withResolvers<void>();
    recovery = startStartupRecovery(session.promise, noDelay);
    recovery.stop();
    session.resolve();
    await recovery.done;
    expect(server.staleRequests).toHaveLength(0);
  });
});
