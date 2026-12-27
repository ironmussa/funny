/**
 * Issue #820: an agent's message or tool card was lost when the server did not
 * answer its save within 15 seconds. Runs the real router, message handler,
 * data client and gRPC operations adapter against a scripted server.
 */
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { CLIMessage } from '@funny/core/agents';
import { FailureCode } from '@funny/shared/runner-v2/common';
import { advanceTimersByTimeAsync } from '@funny/test-kit';

import { log } from '../../lib/logger.js';
import { AgentEventRouter } from '../../services/agent-event-router.js';
import { AgentStateTracker } from '../../services/agent-state.js';
import { GrpcOperationOutbox } from '../../services/grpc-operation-outbox.js';
import { GrpcOperationsAdapter } from '../../services/grpc-operations-adapter.js';
import type { RunnerGrpcWireMessage } from '../../services/grpc-runner-client.js';
import {
  configureRemoteDataTransport,
  sendRemoteData,
} from '../../services/remote-data-channel.js';
import { invalidateThreadCache } from '../../services/remote-thread-data-client.js';
import { createRemoteThreadManager } from '../../services/remote-thread-manager.js';
import { createMessageHandler, createOrchestrator } from '../helpers/builders-handlers.js';
import { createWsBrokerFake } from '../helpers/builders.js';

mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({ projects: { getProject: vi.fn() } }),
}));

const MUTATIONS = ['insertMessage', 'insertToolCall', 'updateToolCallOutput'] as const;
type Mutation = (typeof MUTATIONS)[number];

/** A server that saves each idempotency key once, and may answer nothing. */
class ScriptedServer {
  /** Operation kinds the server does not answer (nor save) while they are here. */
  readonly silent = new Set<string>();
  readonly tries: { kind: Mutation; key: string; body: string }[] = [];
  readonly saved = new Map<string, { kind: Mutation; id: string; body: any }>();
  adapter!: GrpcOperationsAdapter;

  send(message: RunnerGrpcWireMessage): boolean {
    const { correlationId, idempotencyKey: key } = message.metadata;
    const kind = MUTATIONS.find((name) => message[name] !== undefined);
    if (kind) this.tries.push({ kind, key, body: JSON.stringify(message[kind]) });
    const named = kind ?? Object.keys(message).find((name) => name !== 'metadata')!;
    if (this.silent.has(named)) return true;
    if (!kind) {
      const lookup = named === 'getThread' || named === 'findToolCall' || named === 'getToolCall';
      const answer =
        named === 'getThread'
          ? { success: { thread: { value: { id: 't1', userId: 'u1', status: 'running' } } } }
          : lookup
            ? { failure: { code: FailureCode.NOT_FOUND, message: 'none' } }
            : { success: { acknowledgement: {} } };
      queueMicrotask(() => this.adapter.receive({ correlationId, ...answer }));
      return true;
    }
    if (!this.saved.has(key)) {
      this.saved.set(key, { kind, id: `${kind}-${this.saved.size + 1}`, body: message[kind] });
    }
    const { id } = this.saved.get(key)!;
    queueMicrotask(() =>
      this.adapter.receive({ correlationId, success: { insertedRecord: { id } } }),
    );
    return true;
  }

  savedOf(kind: Mutation) {
    return [...this.saved.values()].filter((row) => row.kind === kind);
  }
  triesOf(kind: Mutation) {
    return this.tries.filter((entry) => entry.kind === kind);
  }
}

const text = (id: string, content: string): CLIMessage => ({
  type: 'assistant',
  hasStableMessageId: true,
  message: { id, content: [{ type: 'text', text: content }] },
});
const toolUse = (id: string, ...toolIds: string[]): CLIMessage => ({
  type: 'assistant',
  message: {
    id,
    content: toolIds.map((toolId) => ({
      type: 'tool_use' as const,
      id: toolId,
      name: 'Read',
      input: { file_path: toolId },
    })),
  },
});
const toolResult = (...toolIds: string[]): CLIMessage => ({
  type: 'user',
  message: {
    content: toolIds.map((toolId) => ({
      type: 'tool_result' as const,
      tool_use_id: toolId,
      content: `output of ${toolId}`,
    })),
  },
});

describe('an agent works while the server does not answer (#820)', () => {
  let server: ScriptedServer;
  let router: AgentEventRouter;
  let state: AgentStateTracker;
  const broker = createWsBrokerFake();
  const orchestrator = { current: createOrchestrator() };

  beforeEach(() => {
    vi.useFakeTimers();
    // The data client is one per process: its cached row would hide a read.
    invalidateThreadCache('t1');
    broker.emit.mockReset();
    broker.emitToUser.mockReset();
    server = new ScriptedServer();
    server.adapter = new GrpcOperationsAdapter(
      { send: (_name, message) => server.send(message) },
      new GrpcOperationOutbox(':memory:'),
    );
    const { adapter } = server;
    configureRemoteDataTransport({ request: adapter.request.bind(adapter) });
    orchestrator.current = createOrchestrator();
    state = new AgentStateTracker();
    state.threadUserIds.set('t1', 'u1');
    state.threadUserIds.set('t2', 'u1');
    const threads = createRemoteThreadManager();
    router = new AgentEventRouter(
      orchestrator.current,
      state,
      createMessageHandler(state, threads, broker),
      threads,
      broker,
    );
  });

  afterEach(() => {
    router.destroy();
    server.adapter.shutdown();
    configureRemoteDataTransport(null);
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const receive = (msg: CLIMessage, threadId = 't1') =>
    orchestrator.current.emit('agent:message', threadId, msg);
  const shown = (type: string) =>
    broker.emitToUser.mock.calls.map(([, event]) => event).filter((event) => event.type === type);

  test('a message whose first save gets no answer is saved once, shown once, and first', async () => {
    const error = vi.spyOn(log, 'error');
    const warn = vi.spyOn(log, 'warn');
    server.silent.add('insertMessage');
    receive(text('m1', 'first'));
    receive(text('m2', 'second'));
    await advanceTimersByTimeAsync(15_000);
    expect(shown('agent:message')).toEqual([]);

    server.silent.clear();
    await advanceTimersByTimeAsync(30_000);

    expect(server.savedOf('insertMessage').map((row) => row.body.content)).toEqual([
      'first',
      'second',
    ]);
    expect(shown('agent:message').map((event: any) => event.data.content)).toEqual([
      'first',
      'second',
    ]);
    const [first, second] = server.triesOf('insertMessage');
    expect(second).toEqual(first!);
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  test('every tool card and output of a pause is saved once and shown once', async () => {
    const error = vi.spyOn(log, 'error');
    for (const kind of MUTATIONS) server.silent.add(kind);
    receive(toolUse('m1', 'a', 'b'));
    receive(toolResult('a', 'b'));
    await advanceTimersByTimeAsync(40_000);
    server.silent.delete('insertMessage');
    await advanceTimersByTimeAsync(60_000);
    server.silent.delete('insertToolCall');
    await advanceTimersByTimeAsync(60_000);
    server.silent.clear();
    await advanceTimersByTimeAsync(60_000);

    expect(server.savedOf('insertToolCall').map((row) => row.body.input)).toEqual([
      '{"file_path":"a"}',
      '{"file_path":"b"}',
    ]);
    expect(shown('agent:tool_call').map((event: any) => event.data.input.file_path)).toEqual([
      'a',
      'b',
    ]);
    expect(server.savedOf('updateToolCallOutput').map((row) => row.body.output)).toEqual([
      'output of a',
      'output of b',
    ]);
    expect(shown('agent:tool_output').map((event: any) => event.data.output)).toEqual([
      'output of a',
      'output of b',
    ]);
    expect(error).not.toHaveBeenCalled();
  });

  test('a lookup that gets no answer does not lose the tool card that follows it', async () => {
    server.silent.add('findToolCall');
    // A message this process did not create: its tool calls are looked up first.
    state.currentAssistantMsgId.set('t1', 'from-before');
    receive(toolUse('m1', 'a'));
    await advanceTimersByTimeAsync(20_000);
    server.silent.clear();
    await advanceTimersByTimeAsync(30_000);
    expect(shown('agent:tool_call')).toHaveLength(1);
  });

  test('a status write that fails does not lose the message that reopens the run', async () => {
    server.silent.add('getThread');
    state.resultReceived.add('t1');
    receive(text('m1', 'continued'));
    await advanceTimersByTimeAsync(20_000);
    expect(shown('agent:message').map((event: any) => event.data.content)).toEqual(['continued']);
  });

  test('a status write or a thread read that fails loses none of the next blocks', async () => {
    server.silent.add('updateThread');
    server.silent.add('getThread');
    const blocks = toolUse('m1', 'ask', 'edit', 'last');
    if (blocks.type !== 'assistant') throw new Error('unreachable');
    const [ask, edit] = blocks.message.content;
    Object.assign(ask!, { name: 'AskUserQuestion' });
    // Its result reads the thread, to say that the checkout changed.
    Object.assign(edit!, { name: 'Edit' });
    receive(blocks);
    receive(toolResult('edit', 'last'));
    await advanceTimersByTimeAsync(10 * 60_000);
    expect(shown('agent:tool_call')).toHaveLength(3);
    expect(shown('agent:tool_output').map((event: any) => event.data.output)).toEqual([
      'output of edit',
      'output of last',
    ]);
  });

  test('a thread whose save waits does not hold another thread', async () => {
    server.silent.add('insertMessage');
    receive(text('m1', 'waits'), 't1');
    await advanceTimersByTimeAsync(15_500);
    server.silent.clear();
    receive(text('m2', 'goes on'), 't2');
    await advanceTimersByTimeAsync(100);
    expect(shown('agent:message').map((event: any) => event.data.content)).toEqual(['goes on']);
  });

  test('saves that wait take none of the shared slots, and need none', async () => {
    server.silent.add('insertMessage');
    for (let index = 0; index < 25; index += 1) receive(text('m', 'waits'), `thread-${index}`);
    await advanceTimersByTimeAsync(60_000);
    await sendRemoteData('data:get_thread', { threadId: 't1' });

    server.silent.clear();
    server.silent.add('getProject');
    const reads = Array.from({ length: 20 }, () =>
      sendRemoteData('data:get_project', { projectId: 'p1' }).catch(() => null),
    );
    receive(text('m1', 'saved'));
    await advanceTimersByTimeAsync(14_000);
    expect(shown('agent:message').map((event: any) => event.data.content)).toContain('saved');
    await advanceTimersByTimeAsync(1_000);
    await Promise.all(reads);
  });
});
