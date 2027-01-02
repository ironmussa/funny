import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';

import { log } from '../../lib/logger.js';
import { telemetry } from '../../lib/telemetry.js';
import {
  observeRunnerGrpc,
  sendRunnerGrpcTotals,
} from '../../services/grpc/transport-observability.js';

afterEach(() => {
  // Totals are kept between observations: none may reach the next test.
  sendRunnerGrpcTotals();
  mock.restore();
});

describe('runner gRPC transport observability', () => {
  test('emits protocol and epoch health signals without arbitrary secret or payload fields', () => {
    const info = spyOn(log, 'info').mockImplementation(() => log);
    const debug = spyOn(log, 'debug').mockImplementation(() => log);
    const addMetric = spyOn(telemetry, 'addMetric').mockImplementation(() => undefined);
    const addHistogram = spyOn(telemetry, 'addHistogram').mockImplementation(() => undefined);

    // Fields outside the observation type, which a caller could still pass.
    const unlisted = { credential: 'must-not-appear', payload: { private: true } };
    observeRunnerGrpc({
      ...unlisted,
      event: 'operation-completed',
      streamClass: 'operations',
      status: 'ok',
      runnerId: 'runner-1',
      correlationId: 'correlation-1',
      protocolVersion: 'runner.v2.0',
      sessionEpoch: 7n,
      queueDepth: 3,
      latencyMs: 12,
    });
    sendRunnerGrpcTotals();

    expect(addMetric).toHaveBeenCalledTimes(2);
    expect(addHistogram).toHaveBeenCalledTimes(1);
    expect(addMetric.mock.calls[0]?.[0]).toMatchObject({
      name: 'runner.grpc.transport.events',
      attributes: {
        protocolVersion: 'runner.v2.0',
        streamClass: 'operations',
        event: 'operation-completed',
        status: 'ok',
      },
    });
    // winston's typings name only the one-argument overload; the logger passes (message, meta).
    // One per operation: counted by the metric, logged at debug only.
    expect(info).not.toHaveBeenCalled();
    const call: readonly unknown[] = debug.mock.calls[0] ?? [];
    const logged = call[1];
    expect(logged).toMatchObject({
      protocolVersion: 'runner.v2.0',
      sessionEpoch: '7',
      queueDepth: 3,
      latencyMs: 12,
    });
    expect(logged).not.toHaveProperty('credential');
    expect(logged).not.toHaveProperty('payload');
  });

  test('a successful per-message event is a debug log, a lifecycle event an info log', () => {
    const info = spyOn(log, 'info').mockImplementation(() => log);
    const debug = spyOn(log, 'debug').mockImplementation(() => log);
    spyOn(telemetry, 'addMetric').mockImplementation(() => undefined);

    observeRunnerGrpc({ event: 'event-receipt', streamClass: 'events', status: 'ok' });
    observeRunnerGrpc({ event: 'operation-completed', streamClass: 'operations', status: 'ok' });
    expect(debug).toHaveBeenCalledTimes(2);
    expect(info).not.toHaveBeenCalled();

    observeRunnerGrpc({ event: 'stream-opened', streamClass: 'control', status: 'ok' });
    observeRunnerGrpc({ event: 'session-activated', streamClass: 'control', status: 'ok' });
    expect(info).toHaveBeenCalledTimes(2);
    expect(debug).toHaveBeenCalledTimes(2);
  });

  test('a failed per-message event is still a warning', () => {
    const warn = spyOn(log, 'warn').mockImplementation(() => log);
    const debug = spyOn(log, 'debug').mockImplementation(() => log);
    spyOn(telemetry, 'addMetric').mockImplementation(() => undefined);

    observeRunnerGrpc({
      event: 'operation-completed',
      streamClass: 'operations',
      status: 'UNAVAILABLE',
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(debug).not.toHaveBeenCalled();
  });

  test('warns and records typed failures, reconnects, and gaps', () => {
    const warn = spyOn(log, 'warn').mockImplementation(() => log);
    const addMetric = spyOn(telemetry, 'addMetric').mockImplementation(() => undefined);
    const addHistogram = spyOn(telemetry, 'addHistogram').mockImplementation(() => undefined);

    observeRunnerGrpc({
      event: 'event-gap',
      streamClass: 'events',
      status: 'DEADLINE_EXCEEDED',
      reconnectReason: 'session-replaced',
      gapSize: 2,
    });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(addMetric).toHaveBeenCalledTimes(1);
    expect(addHistogram).toHaveBeenCalledTimes(1);
    // winston's typings name only the one-argument overload; the logger passes (message, meta).
    const call: readonly unknown[] = warn.mock.calls[0] ?? [];
    const logged = call[1];
    expect(logged).toMatchObject({
      status: 'DEADLINE_EXCEEDED',
      reconnectReason: 'session-replaced',
      gapSize: 2,
    });
  });

  test('records stream-closed lifetime under runner.grpc.stream.duration, not runner.grpc.latency', () => {
    const info = spyOn(log, 'info').mockImplementation(() => log);
    spyOn(telemetry, 'addMetric').mockImplementation(() => undefined);
    const addHistogram = spyOn(telemetry, 'addHistogram').mockImplementation(() => undefined);

    observeRunnerGrpc({
      event: 'stream-closed',
      streamClass: 'control',
      status: 'ok',
      runnerId: 'runner-1',
      streamDurationMs: 82_600,
    });

    expect(info).toHaveBeenCalledTimes(1);
    expect(addHistogram).toHaveBeenCalledTimes(1);
    expect(addHistogram.mock.calls[0]?.[0]).toMatchObject({
      name: 'runner.grpc.stream.duration',
      value: 82_600,
      attributes: {
        streamClass: 'control',
        event: 'stream-closed',
        status: 'ok',
      },
    });
  });

  test('successful messages are sent as totals, with every latency', () => {
    spyOn(log, 'debug').mockImplementation(() => log);
    const addMetric = spyOn(telemetry, 'addMetric').mockImplementation(() => undefined);
    const addHistogram = spyOn(telemetry, 'addHistogram').mockImplementation(() => undefined);

    for (const [queueDepth, latencyMs] of [
      [1, 5],
      [4, 900],
      [2, 7],
    ]) {
      observeRunnerGrpc({
        event: 'operation-completed',
        streamClass: 'operations',
        status: 'ok',
        queueDepth,
        latencyMs,
      });
    }
    observeRunnerGrpc({ event: 'event-receipt', streamClass: 'events', status: 'ok' });
    expect(addMetric).not.toHaveBeenCalled();

    sendRunnerGrpcTotals();
    const points = addMetric.mock.calls.map(([{ name, value, attributes }]) => [
      name,
      value,
      attributes?.event,
    ]);
    expect(points).toEqual([
      ['runner.grpc.transport.events', 3, 'operation-completed'],
      ['runner.grpc.queue.depth', 4, 'operation-completed'],
      ['runner.grpc.transport.events', 1, 'event-receipt'],
    ]);
    expect(addHistogram.mock.calls.map(([{ value }]) => value)).toEqual([5, 900, 7]);

    // Each message is counted once.
    sendRunnerGrpcTotals();
    expect(addMetric).toHaveBeenCalledTimes(3);
  });

  test('a failure is recorded at once', () => {
    spyOn(log, 'warn').mockImplementation(() => log);
    const addMetric = spyOn(telemetry, 'addMetric').mockImplementation(() => undefined);
    observeRunnerGrpc({
      event: 'operation-failed',
      streamClass: 'operations',
      status: 'UNAVAILABLE',
    });
    expect(addMetric).toHaveBeenCalledTimes(1);
  });
});
