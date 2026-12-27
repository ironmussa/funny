import type { JsonObject, JsonValue } from '@bufbuild/protobuf';
import { waitFor } from '@funny/shared/async';
import {
  dataOperationNamed,
  dataOperationOfKind,
  toWireOperation,
  wireValueOf,
  type DataOperationName,
} from '@funny/shared/runner-data-operations';
import { FailureCode } from '@funny/shared/runner-v2/common';
import { nanoid } from 'nanoid';

import { DataRequestTimeoutError } from '../lib/data-request-timeout-error.js';
import { log } from '../lib/logger.js';
import { GrpcOperationOutbox } from './grpc-operation-outbox.js';
import type { RunnerGrpcWireMessage } from './grpc-runner-client.js';

const OPERATION_TIMEOUT_MS = 15_000;
const CONNECTION_TIMEOUT_MS = 30_000;

/** A `data:x` operation of the runner data operation catalog. */
export type RunnerOperationEventType = DataOperationName;

/**
 * What a runner operation resolves with: the JSON form of the server's answer
 * (a field the answer lacks is left `undefined`).
 */
export type RunnerOperationOutcome =
  | JsonValue
  | { readonly [field: string]: RunnerOperationOutcome | undefined };

/** proto3 JSON of `runner.v2.OperationSuccess` (int64 fields are decimal strings). */
export interface OperationSuccessJson {
  acknowledgement?: JsonObject;
  thread?: { value?: JsonObject };
  threadMessages?: {
    messages?: JsonObject[];
    hasMore?: boolean;
    hasMoreAfter?: boolean;
    total?: string;
    windowStart?: string;
    leadingUserMessage?: JsonObject;
  };
  toolCall?: { id?: string; name?: string; input?: string; output?: string };
  insertedRecord?: { id?: string };
  deletedRecords?: { count?: string };
  operationResponse?: JsonObject;
}

type PendingOperation = {
  eventType: RunnerOperationEventType;
  kind: string;
  value: JsonObject;
  resolve(value: RunnerOperationOutcome): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
  idempotencyKey?: string;
};

export interface GrpcOperationSender {
  /** Whether a session took the message; `true` also when its write buffer is full. */
  send(name: 'operations', message: RunnerGrpcWireMessage): boolean;
}

/** A runner.v2 operation: the `OperationsRequest` field name and its value. */
export interface RunnerOperation {
  kind: string;
  value: JsonObject;
}

/**
 * What the runner sends for a caller's `body`: the mapping the operation
 * declares in the catalog, as protobuf JSON.
 */
export function mapRunnerOperation<Body extends object>(
  eventType: RunnerOperationEventType,
  body: Body,
): RunnerOperation {
  return toWireOperation(eventType, body);
}

export function mapRunnerOperationOutcome(
  kind: string,
  success: OperationSuccessJson,
): RunnerOperationOutcome {
  if (success.operationResponse !== undefined) return success.operationResponse;
  if (success.threadMessages)
    return { type: 'data:get_thread_messages_response', ...success.threadMessages };
  if (success.thread) return { type: 'data:get_thread_response', thread: success.thread.value };
  if (success.toolCall) return { type: 'data:get_tool_call_response', toolCall: success.toolCall };
  if (success.insertedRecord) {
    if (kind === 'insertMessage') return { messageId: success.insertedRecord.id };
    if (kind === 'insertToolCall') return { toolCallId: success.insertedRecord.id };
    return { commentId: success.insertedRecord.id };
  }
  if (success.deletedRecords) return { deletedCount: Number(success.deletedRecords.count) };
  return { success: true };
}

/** What a caller reads when the server answers NOT_FOUND to a lookup. */
function missingOperationResult(kind: string): RunnerOperationOutcome | undefined {
  const notFound = dataOperationOfKind(kind)?.notFound;
  if (notFound === 'thread') return { type: 'data:get_thread_response', thread: null };
  if (notFound === 'toolCall') return { type: 'data:get_tool_call_response', toolCall: null };
  return undefined;
}

/** What a caller is rejected with when the server answers a failure. */
function failureError(
  eventType: RunnerOperationEventType,
  failure: { code?: unknown; message?: unknown },
): Error {
  const message = String(failure.message ?? 'gRPC operation failed');
  // The server has the same deadline as the runner: its answer can come first.
  if (failure.code === FailureCode.DEADLINE_EXCEEDED) {
    return new DataRequestTimeoutError(eventType, message);
  }
  return new Error(message);
}

/** Anti-corruption layer for application operations over runner.v2 protobuf. */
export class GrpcOperationsAdapter {
  private readonly pending = new Map<string, PendingOperation>();
  private readonly deliveryKeys = new Map<string, string>();
  private shuttingDown = false;

  constructor(
    private readonly sender: GrpcOperationSender,
    private readonly outbox: GrpcOperationOutbox = new GrpcOperationOutbox(),
  ) {}

  request<Body extends object>(eventType: RunnerOperationEventType, input: Body): Promise<any> {
    // A caller outside the type checker (a test double, a stale build) still gets a clear error.
    const declared = dataOperationNamed(eventType);
    if (!declared) throw new Error(`Unsupported gRPC runner operation: ${String(eventType)}`);
    const operation = mapRunnerOperation(eventType, input);
    const correlationId = nanoid();
    const idempotencyKey = declared.persistent ? nanoid() : undefined;
    if (idempotencyKey) {
      this.outbox.enqueue({
        idempotencyKey,
        operationKind: operation.kind,
        payload: operation.value,
      });
    }
    return waitFor((resolve, reject) => {
      const cleanup = () => {
        this.pending.delete(correlationId);
        this.deliveryKeys.delete(correlationId);
        clearTimeout(item.timer);
      };
      const item: PendingOperation = {
        eventType,
        kind: operation.kind,
        value: operation.value,
        resolve: (value) => {
          cleanup();
          resolve(value);
        },
        reject: (error) => {
          cleanup();
          // The waiting caller owns the outcome: once it is told the write failed,
          // the outbox must not replay it later as a ghost write (#193). Only a
          // shutdown leaves the row, so the next process can finish the write.
          if (idempotencyKey && !this.shuttingDown) this.outbox.discard(idempotencyKey);
          reject(error);
        },
        // This deadline is reset after delivery; unref keeps it from owning process lifetime.
        timer: setTimeout(() => {
          item.reject(
            new DataRequestTimeoutError(
              eventType,
              `Data request timed out waiting for runner connection (${eventType})`,
            ),
          );
        }, CONNECTION_TIMEOUT_MS),
        idempotencyKey,
      };
      item.timer.unref?.();
      this.pending.set(correlationId, item);
      try {
        this.send(correlationId, operation.kind, operation.value, idempotencyKey);
      } catch (error) {
        item.reject(error instanceof Error ? error : new Error(String(error)));
      }
      // Also release resources if the Effect wait is interrupted.
      return cleanup;
    });
  }

  activated(): void {
    for (const [correlationId, item] of this.pending) {
      this.send(correlationId, item.kind, item.value, item.idempotencyKey);
    }
    const liveKeys = new Set(
      [...this.pending.values()].flatMap((item) =>
        item.idempotencyKey ? [item.idempotencyKey] : [],
      ),
    );
    const reportDropped = (idempotencyKey: string, reason: string, detail?: string) => {
      log.warn('Dropped gRPC outbox entry instead of replaying it', {
        namespace: 'grpc-outbox',
        idempotencyKey,
        reason,
        detail,
      });
    };
    for (const item of this.outbox.replayable({ onDropped: reportDropped })) {
      if (liveKeys.has(item.idempotencyKey)) continue;
      try {
        // SAFETY: the outbox holds only the operation values `request` enqueued,
        // which `mapRunnerOperation` returned as JSON objects.
        const payload = item.payload as JsonObject;
        this.send(nanoid(), item.operationKind, payload, item.idempotencyKey);
      } catch (error) {
        // A row that cannot be encoded never will be: drop it and keep replaying.
        this.outbox.discard(item.idempotencyKey);
        reportDropped(
          item.idempotencyKey,
          'unsendable',
          error instanceof Error ? error.message : String(error),
        );
      }
    }
  }

  receive(message: RunnerGrpcWireMessage): void {
    const correlationId = String(message.correlationId ?? '');
    const pending = this.pending.get(correlationId);
    const deliveryKey = this.deliveryKeys.get(correlationId);
    this.deliveryKeys.delete(correlationId);
    if (deliveryKey && (message.success || message.failure)) this.outbox.confirm(deliveryKey);
    if (message.failure) {
      if (!pending) return;
      if (message.failure.code === FailureCode.NOT_FOUND) {
        const missing = missingOperationResult(pending.kind);
        if (missing !== undefined) return pending.resolve(missing);
      }
      pending.reject(failureError(pending.eventType, message.failure));
      return;
    }
    if (message.success && pending) {
      pending.resolve(mapRunnerOperationOutcome(pending.kind, message.success));
    }
  }

  shutdown(): void {
    this.shuttingDown = true;
    for (const item of this.pending.values()) {
      item.reject(new Error('gRPC runner transport shut down'));
    }
    this.pending.clear();
    this.deliveryKeys.clear();
    this.outbox.close();
  }

  private send(
    correlationId: string,
    kind: string,
    value: JsonObject,
    idempotencyKey?: string,
  ): void {
    const sent = this.sender.send('operations', {
      metadata: {
        correlationId,
        deadline: new Date(Date.now() + OPERATION_TIMEOUT_MS).toISOString(),
        ...(idempotencyKey ? { idempotencyKey } : undefined),
      },
      [kind]: wireValueOf(kind, value),
    });
    if (sent) {
      const pending = this.pending.get(correlationId);
      if (pending) {
        clearTimeout(pending.timer);
        pending.timer = setTimeout(() => {
          pending.reject(
            new DataRequestTimeoutError(
              pending.eventType,
              `Data request timed out (${pending.eventType})`,
            ),
          );
        }, OPERATION_TIMEOUT_MS);
        pending.timer.unref?.();
      }
    }
    if (sent && idempotencyKey) {
      this.deliveryKeys.set(correlationId, idempotencyKey);
      this.outbox.markAttempt(idempotencyKey);
    }
  }
}
