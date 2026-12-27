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
import type { ServerCallOptions } from './server-interfaces.js';

const OPERATION_TIMEOUT_MS = 15_000;
const CONNECTION_TIMEOUT_MS = 30_000;
/** Wait before each new try of an operation sent `untilAnswered`: 1 s, doubled up to this. */
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 10_000;
/**
 * How long a server that does answer may keep refusing an `untilAnswered`
 * operation with "try again" before the caller is told. A server that crashed
 * between claiming a key and saving its outcome answers that for the key's
 * whole retention, which would hold the thread's messages for a day.
 */
const REFUSED_RETRY_LIMIT_MS = 10 * 60_000;

function retryDelayMs(failedTries: number): number {
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (failedTries - 1));
}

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
  /** The one wait in progress: for a session, for the answer, or before the next try. */
  timer?: ReturnType<typeof setTimeout>;
  idempotencyKey?: string;
  untilAnswered: boolean;
  /** Tries that ended without an outcome since the last session became active. */
  failedTries: number;
  /** Whether `timer` is the wait before the next try. */
  backingOff: boolean;
  /** Whether the outbox row already counts a delivery of this caller. */
  attemptNoted: boolean;
  /** Since when the server answers every try with a retryable failure. */
  refusedSince?: number;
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
  /** `untilAnswered` operations the server did not settle in time; one warning while not empty. */
  private readonly overdue = new Set<PendingOperation>();
  private shuttingDown = false;

  constructor(
    private readonly sender: GrpcOperationSender,
    private readonly outbox: GrpcOperationOutbox = new GrpcOperationOutbox(),
  ) {}

  /**
   * Sends one operation and waits for its outcome. Without an answer in time
   * the caller is told it failed and the write is dropped; with
   * `untilAnswered` the caller keeps waiting while the same operation is sent
   * again, so it is never both told of a failure and saved later.
   */
  request<Body extends object>(
    eventType: RunnerOperationEventType,
    input: Body,
    options: ServerCallOptions = {},
  ): Promise<any> {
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
        this.overdue.delete(item);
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
        idempotencyKey,
        untilAnswered: options.untilAnswered === true,
        failedTries: 0,
        backingOff: false,
        attemptNoted: false,
      };
      this.pending.set(correlationId, item);
      // Replaced by the answer's deadline once a session takes the operation.
      this.awaitConnection(item);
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
      item.failedTries = 0;
      item.refusedSince = undefined;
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
    const replay = this.outbox.replayable({
      isLive: (key) => liveKeys.has(key),
      onDropped: reportDropped,
    });
    for (const item of replay) {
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
    if (message.failure?.retryable === true && this.keepsWaiting(correlationId, message.failure)) {
      return;
    }
    const deliveryKey = this.deliveryKeys.get(correlationId);
    this.deliveryKeys.delete(correlationId);
    if (deliveryKey && (message.success || message.failure)) this.outbox.confirm(deliveryKey);
    if (!pending) return;
    if (message.failure) this.settleFailure(pending, message.failure);
    else if (message.success) {
      pending.resolve(mapRunnerOperationOutcome(pending.kind, message.success));
    }
  }

  /** Whether an operation the server answered "try again" to is left unsettled, its row kept. */
  private keepsWaiting(correlationId: string, failure: { message?: unknown }): boolean {
    const pending = this.pending.get(correlationId);
    if (!pending) {
      // A row of an earlier process has no caller: it waits for the next session.
      this.deliveryKeys.delete(correlationId);
      return true;
    }
    if (!pending.untilAnswered) return false;
    this.refused(correlationId, pending, String(failure.message ?? ''));
    return true;
  }

  private settleFailure(
    pending: PendingOperation,
    failure: { code?: unknown; message?: unknown },
  ): void {
    const missing =
      failure.code === FailureCode.NOT_FOUND ? missingOperationResult(pending.kind) : undefined;
    if (missing !== undefined) pending.resolve(missing);
    else pending.reject(failureError(pending.eventType, failure));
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

  /** (Re)start the operation's one timer; unref keeps it from owning process lifetime. */
  private arm(item: PendingOperation, delayMs: number, elapsed: () => void): void {
    clearTimeout(item.timer);
    item.timer = setTimeout(elapsed, delayMs);
    item.timer.unref?.();
  }

  private awaitConnection(item: PendingOperation): void {
    this.arm(item, CONNECTION_TIMEOUT_MS, () => {
      const error = new DataRequestTimeoutError(
        item.eventType,
        `Data request timed out waiting for runner connection (${item.eventType})`,
      );
      // `activated` sends an operation that is still pending.
      if (item.untilAnswered) this.noteOverdue(item, error.message);
      else item.reject(error);
    });
  }

  private awaitAnswer(correlationId: string, item: PendingOperation): void {
    this.arm(item, OPERATION_TIMEOUT_MS, () => {
      const error = new DataRequestTimeoutError(
        item.eventType,
        `Data request timed out (${item.eventType})`,
      );
      if (!item.untilAnswered) return item.reject(error);
      item.refusedSince = undefined;
      this.retryLater(correlationId, item, error.message);
    });
  }

  /** The server answered "try again" to an `untilAnswered` operation. */
  private refused(correlationId: string, item: PendingOperation, reason: string): void {
    // The late refusal of a try already given up: the next one is on its way.
    if (item.backingOff) return;
    item.refusedSince ??= Date.now();
    if (Date.now() - item.refusedSince >= REFUSED_RETRY_LIMIT_MS) {
      item.reject(new Error(`The server kept refusing ${item.eventType}: ${reason}`));
      return;
    }
    this.retryLater(correlationId, item, reason);
  }

  private retryLater(correlationId: string, item: PendingOperation, reason: string): void {
    this.noteOverdue(item, reason);
    item.failedTries += 1;
    item.backingOff = true;
    this.arm(item, retryDelayMs(item.failedTries), () => {
      item.backingOff = false;
      try {
        // The same correlation ID: the answer to any try settles the operation.
        const sent = this.send(correlationId, item.kind, item.value, item.idempotencyKey);
        if (!sent) this.awaitConnection(item);
      } catch (error) {
        item.reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private noteOverdue(item: PendingOperation, reason: string): void {
    if (this.overdue.size === 0) {
      log.warn('No outcome from the server for an agent operation; sending it until it answers', {
        namespace: 'runner-grpc',
        operation: item.eventType,
        error: reason,
      });
    }
    this.overdue.add(item);
  }

  /** Whether a session took the operation. */
  private send(
    correlationId: string,
    kind: string,
    value: JsonObject,
    idempotencyKey?: string,
  ): boolean {
    const sent = this.sender.send('operations', {
      metadata: {
        correlationId,
        deadline: new Date(Date.now() + OPERATION_TIMEOUT_MS).toISOString(),
        ...(idempotencyKey ? { idempotencyKey } : undefined),
      },
      [kind]: wireValueOf(kind, value),
    });
    if (!sent) return false;
    const pending = this.pending.get(correlationId);
    if (pending) {
      pending.backingOff = false;
      this.awaitAnswer(correlationId, pending);
    }
    if (idempotencyKey) {
      this.deliveryKeys.set(correlationId, idempotencyKey);
      // The cap on attempts is for rows nobody waits for: the tries of a long
      // outage must not use it up, or the next process would drop the row.
      if (!pending?.attemptNoted) this.outbox.markAttempt(idempotencyKey);
      if (pending?.untilAnswered) pending.attemptNoted = true;
    }
    return true;
  }
}
