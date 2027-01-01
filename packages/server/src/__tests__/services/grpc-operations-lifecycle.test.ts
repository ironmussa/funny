import { describe, expect, spyOn, test } from 'bun:test';
import { EventEmitter } from 'node:events';

import { createSqliteDatabase } from '@funny/shared/db/connection';
import type { JsonObject } from '@funny/shared/json';
import { FailureCode } from '@funny/shared/runner-v2/common';

import { telemetry } from '../../lib/telemetry.js';
import { resolveRunnerGrpcConfig } from '../../services/grpc/config.js';
import {
  createOperationsHandler,
  type OperationExecution,
  type OperationOutcome,
} from '../../services/grpc/operations-handler.js';
import type { RunnerGrpcCall } from '../../services/grpc/runner-grpc-server.js';
import type { RunnerGrpcSessionRegistry } from '../../services/grpc/session-registry.js';
import { sendRunnerGrpcTotals } from '../../services/grpc/transport-observability.js';
import {
  SqlOperationIdempotencyStore,
  type OperationIdempotencyStore,
} from '../../services/operation-idempotency.js';

/**
 * What happens to an accepted operation until its work settles: its deadline,
 * its slot, the session it arrived on and the stream it is answered on.
 */

/** The handler's clock never moves: a timer that fires finds it before every deadline. */
const NOW = Date.parse('2026-12-30T00:00:00.000Z');
const ACK = { type: 'data:ack', success: true };
const READ = { getThread: { threadId: 'thread-1' } };
const WRITE = { updateMessage: { messageId: 'message-1', content: 'edited' } };

const DEADLINE_ANSWER = {
  code: FailureCode.DEADLINE_EXCEEDED,
  message: 'operation deadline exceeded',
  retryable: true,
};

interface Reply {
  correlationId: string;
  success?: unknown;
  failure?: { code: number; message: string; retryable: boolean };
}

function stub<T>(partial: unknown): T {
  // SAFETY: only for the gRPC call and session-registry doubles; each partial
  // provides the members the operations handler uses (write/on, isActive).
  return partial as T;
}

type ReplySlot = ReturnType<typeof Promise.withResolvers<Reply>>;

class FakeCall extends EventEmitter {
  readonly replies: Reply[] = [];
  private readonly waiting = new Map<string, ReplySlot>();

  write(message: unknown): void {
    const reply = stub<Reply>(message);
    this.replies.push(reply);
    this.replyTo(reply.correlationId).resolve(reply);
  }

  replyTo(correlationId: string): ReplySlot {
    const known = this.waiting.get(correlationId) ?? Promise.withResolvers<Reply>();
    this.waiting.set(correlationId, known);
    return known;
  }
}

function openStream(options: {
  execute: (operation: OperationExecution) => Promise<OperationOutcome>;
  idempotency?: OperationIdempotencyStore;
  maxPendingOperations?: number;
  isActive?: () => boolean;
}) {
  const call = new FakeCall();
  const handler = createOperationsHandler(
    {
      ...resolveRunnerGrpcConfig({}),
      maxPendingOperations: options.maxPendingOperations ?? 32,
    },
    stub<RunnerGrpcSessionRegistry>({ isActive: options.isActive ?? (() => true) }),
    {
      now: () => NOW,
      execute: (_context, operation) => options.execute(operation),
      idempotency: options.idempotency ?? {
        execute: async (_input, run) => ({ kind: 'executed', outcome: await run() }),
        cleanupExpired: async () => 0,
      },
    },
  );
  handler(stub<RunnerGrpcCall>(call), {
    correlationId: 'stream-1',
    method: 'operations',
    principal: { runnerId: 'runner-1', userId: 'user-1', tenantId: null },
  });

  /** Sends one operation and resolves with its answer. */
  const send = (
    correlationId: string,
    operation: Record<string, JsonObject>,
    expiresInMs = 60_000,
  ): Promise<Reply> => {
    const expiresAt = NOW + expiresInMs;
    call.emit('data', {
      ...operation,
      session: { sessionEpoch: '1' },
      metadata: {
        correlationId,
        idempotencyKey: 'key-1',
        deadline: {
          seconds: String(Math.floor(expiresAt / 1000)),
          nanos: (expiresAt % 1000) * 1_000_000,
        },
      },
    });
    return call.replyTo(correlationId).promise;
  };
  return { call, send };
}

describe('the answer to an accepted operation', () => {
  test.each([
    ['a read', READ],
    ['a persistent mutation', WRITE],
  ])('%s is answered DEADLINE_EXCEEDED before the clock reaches the deadline', async (_n, op) => {
    const { send } = openStream({ execute: () => new Promise(() => undefined) });

    expect((await send('late', op, 20)).failure).toEqual(DEADLINE_ANSWER);
  });

  test('a mutation whose outcome is not recorded yet is UNAVAILABLE and retryable', async () => {
    let executions = 0;
    const { send } = openStream({
      execute: async () => {
        executions += 1;
        return ACK;
      },
      idempotency: {
        execute: async () => ({ kind: 'in_progress' }),
        cleanupExpired: async () => 0,
      },
    });

    expect((await send('in-progress', WRITE)).failure).toEqual({
      code: FailureCode.UNAVAILABLE,
      message: 'operation outcome is not available yet',
      retryable: true,
    });
    expect(executions).toBe(0);
  });

  test('a session replaced while the operation runs gets no success', async () => {
    let active = true;
    const work = Promise.withResolvers<OperationOutcome>();
    const { call, send } = openStream({ execute: () => work.promise, isActive: () => active });

    const reply = send('replaced', WRITE);
    active = false;
    work.resolve(ACK);

    expect((await reply).failure).toEqual({
      code: FailureCode.UNAVAILABLE,
      message: 'runner session was superseded',
      retryable: true,
    });
    expect(call.replies).toHaveLength(1);
  });

  test('work that fails before its deadline is INTERNAL, without its message', async () => {
    const { send } = openStream({
      execute: async () => {
        throw new Error('secret detail');
      },
    });

    expect((await send('failed', READ)).failure).toEqual({
      code: FailureCode.INTERNAL,
      message: 'operation failed',
      retryable: false,
    });
  });
});

describe('work that outlives its deadline', () => {
  /** Reads whose work the test settles by hand, counting how many run at once. */
  function manualWork() {
    const works: Array<ReturnType<typeof Promise.withResolvers<OperationOutcome>>> = [];
    let running = 0;
    let mostRunning = 0;
    return {
      works,
      mostRunning: () => mostRunning,
      execute: async (): Promise<OperationOutcome> => {
        const work = Promise.withResolvers<OperationOutcome>();
        works.push(work);
        running += 1;
        mostRunning = Math.max(mostRunning, running);
        try {
          return await work.promise;
        } finally {
          running -= 1;
        }
      },
    };
  }

  test.each<[string, (work: ReturnType<typeof manualWork>['works'][number]) => void]>([
    ['resolves', (work) => work.resolve(ACK)],
    // A rejection nobody handles fails this test.
    ['rejects', (work) => work.reject(new Error('too late'))],
  ])('keeps its slot until it %s, and is answered once', async (_name, settle) => {
    const addMetric = spyOn(telemetry, 'addMetric').mockImplementation(() => undefined);
    try {
      const work = manualWork();
      const { call, send } = openStream({ execute: work.execute, maxPendingOperations: 1 });

      expect((await send('first', READ, 20)).failure).toEqual(DEADLINE_ANSWER);
      const second = send('second', READ);
      expect(work.works).toHaveLength(1);
      expect((await second).failure).toEqual({
        code: FailureCode.RESOURCE_EXHAUSTED,
        message: 'pending operation limit exceeded',
        retryable: true,
      });

      settle(work.works[0]!);
      await Bun.sleep(5);
      const third = send('third', READ);
      expect(work.works).toHaveLength(2);
      work.works[1]!.resolve(ACK);
      expect((await third).success).toBeDefined();

      expect(work.mostRunning()).toBe(1);
      expect(call.replies.map((reply) => reply.correlationId)).toEqual([
        'first',
        'second',
        'third',
      ]);
      sendRunnerGrpcTotals();
      const observed = addMetric.mock.calls
        .map(([point]) => point)
        .filter((point) => point.name === 'runner.grpc.transport.events')
        .map((point) => point.attributes?.status);
      expect(observed).toEqual(['DEADLINE_EXCEEDED', 'RESOURCE_EXHAUSTED', 'ok']);
    } finally {
      addMetric.mockRestore();
    }
  });

  test('a mutation is not aborted, and a retry with its key replays its outcome', async () => {
    const connection = createSqliteDatabase({ mode: 'sqlite', path: ':memory:' });
    connection.sqlite!.exec(`
      CREATE TABLE runner_operation_idempotency (
        runner_id TEXT, operation_kind TEXT, idempotency_key TEXT, request_fingerprint TEXT,
        status TEXT, outcome_json TEXT, created_at TEXT, updated_at TEXT, expires_at TEXT,
        PRIMARY KEY (runner_id, operation_kind, idempotency_key)
      )
    `);
    try {
      const work = Promise.withResolvers<OperationOutcome>();
      const signals: AbortSignal[] = [];
      const { send } = openStream({
        execute: (operation) => {
          signals.push(operation.signal);
          return work.promise;
        },
        idempotency: new SqlOperationIdempotencyStore({
          retentionMs: 60_000,
          database: connection.db,
          transaction: async (run) => run(),
        }),
      });

      expect((await send('first', WRITE, 20)).failure).toEqual(DEADLINE_ANSWER);
      expect(signals.map((signal) => signal.aborted)).toEqual([false]);

      work.resolve({ messageId: 'message-1' });
      await Bun.sleep(5);

      expect((await send('retry', WRITE)).success).toEqual({ insertedRecord: { id: 'message-1' } });
      expect(signals).toHaveLength(1);
    } finally {
      connection.close();
    }
  });

  test('a read is aborted at its deadline', async () => {
    let signal: AbortSignal | undefined;
    const { send } = openStream({
      execute: (operation) => {
        signal = operation.signal;
        return new Promise(() => undefined);
      },
    });

    await send('read', READ, 20);
    expect(signal?.aborted).toBe(true);
  });
});

test('closing the stream aborts every active operation and writes nothing more', async () => {
  const work = Promise.withResolvers<OperationOutcome>();
  const signals: AbortSignal[] = [];
  const { call, send } = openStream({
    execute: (operation) => {
      signals.push(operation.signal);
      return work.promise;
    },
  });

  // Past its deadline and still running, so still active.
  await send('late-mutation', WRITE, 20);
  void send('read', READ);
  void send('mutation', WRITE);
  call.emit('close');
  expect(signals.map((signal) => signal.aborted)).toEqual([true, true, true]);

  work.resolve(ACK);
  await Bun.sleep(5);
  expect(call.replies.map((reply) => reply.correlationId)).toEqual(['late-mutation']);
});
