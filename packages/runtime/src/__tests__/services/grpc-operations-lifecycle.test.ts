import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';
import { EventEmitter } from 'node:events';

import { FailureCode } from '@funny/shared/runner-v2/common';
import { advanceTimersByTimeAsync, expectRejection } from '@funny/test-kit';

mock.module('../../services/grpc-operation-outbox.js', () => ({
  GrpcOperationOutbox: class {
    enqueue = vi.fn();
    pending = vi.fn(() => []);
    replayable = vi.fn(() => []);
    markAttempt = vi.fn();
    confirm = vi.fn();
    discard = vi.fn();
    close = vi.fn();
  },
}));

import { DataRequestTimeoutError } from '../../lib/data-request-timeout-error.js';
import { GrpcEventReplayStore } from '../../services/grpc-event-replay-store.js';
import { GrpcOperationOutbox } from '../../services/grpc-operation-outbox.js';
import { GrpcOperationsAdapter } from '../../services/grpc-operations-adapter.js';
import type {
  RunnerGrpcDuplexStream,
  RunnerGrpcWireMessage,
} from '../../services/grpc-runner-client.js';
import { GrpcTeamTransport } from '../../services/grpc-team-transport.js';

/** A stream that takes every message and answers that its write buffer is full. */
class FullStream extends EventEmitter implements RunnerGrpcDuplexStream {
  readonly writes: RunnerGrpcWireMessage[] = [];
  write(message: RunnerGrpcWireMessage): boolean {
    this.writes.push(message);
    return false;
  }
  end(): void {}
  cancel(): void {}
}

describe('GrpcOperationsAdapter request lifecycle', () => {
  let adapter: GrpcOperationsAdapter;
  let outbox: GrpcOperationOutbox;
  const send = vi.fn((_name: 'operations', _message: RunnerGrpcWireMessage) => true);
  const correlationId = () => send.mock.calls.at(-1)![1].metadata.correlationId;

  beforeEach(() => {
    vi.useFakeTimers();
    send.mockReset().mockReturnValue(true);
    outbox = new GrpcOperationOutbox(':memory:');
    adapter = new GrpcOperationsAdapter({ send }, outbox);
  });

  afterEach(() => {
    adapter.shutdown();
    vi.useRealTimers();
  });

  test('expires disconnected reads after 30 seconds and removes them from reconnect', async () => {
    send.mockReturnValue(false);
    const result = expectRejection(
      adapter.request('data:get_thread', { threadId: 't1' }),
      'timed out waiting for runner connection',
    );
    await advanceTimersByTimeAsync(29_999);
    expect(vi.getTimerCount()).toBe(1);
    await advanceTimersByTimeAsync(1);
    await result;
    adapter.activated();
    expect(send).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('restarts the 15-second response deadline on each successful delivery', async () => {
    send.mockReturnValue(false);
    const result = expectRejection(
      adapter.request('data:get_thread', {}),
      'Data request timed out (data:get_thread)',
    );
    await advanceTimersByTimeAsync(29_000);
    send.mockReturnValue(true);
    adapter.activated();
    await advanceTimersByTimeAsync(14_000);
    adapter.activated();
    await advanceTimersByTimeAsync(14_999);
    expect(vi.getTimerCount()).toBe(1);
    await advanceTimersByTimeAsync(1);
    await result;
    adapter.activated();
    expect(send).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  test.each(['success', 'missing', 'failure'] as const)('cleans up after %s', async (outcome) => {
    const request = adapter.request('data:get_thread', {});
    const message =
      outcome === 'success'
        ? { success: { thread: { value: { id: 't1' } } } }
        : {
            failure: {
              code: outcome === 'missing' ? FailureCode.NOT_FOUND : FailureCode.INTERNAL,
              message: 'failed',
            },
          };
    adapter.receive({ correlationId: correlationId(), ...message });
    if (outcome === 'failure') await expect(request).rejects.toThrow('failed');
    else
      await expect(request).resolves.toEqual({
        type: 'data:get_thread_response',
        thread: outcome === 'missing' ? null : { id: 't1' },
      });
    expect(vi.getTimerCount()).toBe(0);
    adapter.activated();
    expect(send).toHaveBeenCalledTimes(1);
  });

  // Issue #816: a late answer is told apart from any other failure.
  test.each([
    ['no answer', true, 15_000, 'Data request timed out (data:get_thread)'],
    [
      'no connection',
      false,
      30_000,
      'Data request timed out waiting for runner connection (data:get_thread)',
    ],
  ] as const)('%s in time rejects with the typed error', async (_case, sent, waitMs, message) => {
    send.mockReturnValue(sent);
    const failure = adapter.request('data:get_thread', {}).catch((error: unknown) => error);
    await advanceTimersByTimeAsync(waitMs);
    const error = await failure;
    expect(error).toBeInstanceOf(DataRequestTimeoutError);
    expect(error).toMatchObject({ operation: 'data:get_thread', message });
  });

  test("the server's own deadline rejects with the typed error", async () => {
    const failure = adapter.request('data:get_thread', {}).catch((error: unknown) => error);
    adapter.receive({
      correlationId: correlationId(),
      failure: { code: FailureCode.DEADLINE_EXCEEDED, message: 'operation deadline exceeded' },
    });
    const error = await failure;
    expect(error).toBeInstanceOf(DataRequestTimeoutError);
    expect(error).toMatchObject({ operation: 'data:get_thread' });
  });

  test('another server failure is not a timeout', async () => {
    const failure = adapter.request('data:get_thread', {}).catch((error: unknown) => error);
    adapter.receive({
      correlationId: correlationId(),
      failure: { code: FailureCode.INTERNAL, message: 'operation failed' },
    });
    const error = await failure;
    expect(error).toMatchObject({ message: 'operation failed' });
    expect(error).not.toBeInstanceOf(DataRequestTimeoutError);
  });

  test('rejects send errors without retaining a pending read or timer', async () => {
    const error = new Error('send failed');
    send.mockImplementationOnce(() => {
      throw error;
    });
    await expect(adapter.request('data:get_thread', {})).rejects.toBe(error);
    expect(vi.getTimerCount()).toBe(0);
    adapter.activated();
    expect(send).toHaveBeenCalledTimes(1);
  });

  test('shutdown rejects every pending request and clears all timers', async () => {
    const first = expectRejection(adapter.request('data:get_thread', {}), 'transport shut down');
    const second = expectRejection(adapter.request('data:get_project', {}), 'transport shut down');
    adapter.shutdown();
    await Promise.all([first, second]);
    expect(vi.getTimerCount()).toBe(0);
    expect(outbox.close).toHaveBeenCalledTimes(1);
  });

  test('discards timed-out mutations so a reconnect never replays them', async () => {
    const result = expectRejection(
      adapter.request('data:update_thread', {
        threadId: 't1',
        updates: { status: 'completed' },
      }),
      'Data request timed out',
    );
    const key = send.mock.calls[0][1].metadata.idempotencyKey;
    await advanceTimersByTimeAsync(15_000);
    await result;
    expect(outbox.discard).toHaveBeenCalledWith(key);
    adapter.activated();
    expect(send).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('shutdown leaves pending mutations in the outbox for the next process', async () => {
    const result = expectRejection(
      adapter.request('data:update_thread', { threadId: 't1', updates: {} }),
      'transport shut down',
    );
    adapter.shutdown();
    await result;
    expect(outbox.discard).not.toHaveBeenCalled();
    expect(outbox.close).toHaveBeenCalledTimes(1);
  });
});

describe('operations over a session whose write buffer is full (#819)', () => {
  let transport: GrpcTeamTransport;
  let outbox: GrpcOperationOutbox;
  let streams: Map<string, FullStream>;

  beforeEach(() => {
    vi.useFakeTimers();
    streams = new Map();
    outbox = new GrpcOperationOutbox(':memory:');
    transport = new GrpcTeamTransport({
      endpoint: 'grpc.example.test:50051',
      token: 'runner-token',
      runner: { instanceId: 'r', name: 'r', hostname: 'h', operatingSystem: 'linux' },
      transportFactory: () => ({
        open: (name) => {
          const stream = new FullStream();
          streams.set(name, stream);
          return stream;
        },
        close: () => {},
      }),
      outbox,
      events: new GrpcEventReplayStore(':memory:'),
      handleTunnel: async () => new Response('hi'),
    });
    transport.start();
  });

  afterEach(() => {
    transport.shutdown();
    vi.useRealTimers();
  });

  const activate = () =>
    streams
      .get('control')!
      .emit('data', { hello: { sessionEpoch: '1', heartbeatInterval: '15s' } });

  test('a write that returns false was delivered: 15 seconds for the answer', async () => {
    activate();
    let failure = 'none';
    const settled = transport
      .request('data:job_list_running', { payload: {} })
      .catch((error: Error) => (failure = error.message));
    expect(streams.get('operations')!.writes).toHaveLength(1);
    await advanceTimersByTimeAsync(15_000);
    expect(failure).toBe('Data request timed out (data:job_list_running)');
    await settled;
  });

  test('a mutation written to a full buffer is noted in the outbox and confirmed', async () => {
    activate();
    const result = transport.request('data:update_thread', { threadId: 't1', updates: {} });
    const { metadata } = streams.get('operations')!.writes[0]!;
    expect(outbox.markAttempt).toHaveBeenCalledWith(metadata.idempotencyKey);
    streams
      .get('operations')!
      .emit('data', { correlationId: metadata.correlationId, success: { acknowledgement: {} } });
    await result;
    expect(outbox.confirm).toHaveBeenCalledWith(metadata.idempotencyKey);
  });

  test('a tunnel response still waits for the buffer to drain', async () => {
    activate();
    const tunnel = streams.get('tunnel')!;
    tunnel.writes.length = 0;
    tunnel.emit('data', { tunnelId: 'x', requestStart: { method: 'GET', path: '/' } });
    tunnel.emit('data', { tunnelId: 'x', end: {} });
    await advanceTimersByTimeAsync(1);
    expect(tunnel.writes).toEqual([expect.objectContaining({ responseStart: expect.anything() })]);

    tunnel.emit('drain');
    await advanceTimersByTimeAsync(1);
    expect(tunnel.writes[1]).toMatchObject({ data: { sequence: '1' } });
    expect(tunnel.writes).toHaveLength(2);
  });

  test('without a session it was not sent, and goes out on activation', async () => {
    const result = expectRejection(
      transport.request('data:get_thread', { threadId: 't1' }),
      'Data request timed out (data:get_thread)',
    );
    await advanceTimersByTimeAsync(29_000);
    expect(streams.has('operations')).toBe(false);
    activate();
    expect(streams.get('operations')!.writes).toHaveLength(1);
    await advanceTimersByTimeAsync(15_000);
    await result;
  });
});
