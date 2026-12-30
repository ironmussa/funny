import type { JsonObject } from '@bufbuild/protobuf';
import { runAsync } from '@funny/shared/async';
import {
  DATA_OPERATIONS,
  checkDataRequest,
  dataOperationOfKind,
  type AnyDataOperation,
  type DataOperationKind,
  type CheckedDataRequest,
} from '@funny/shared/runner-data-operations';
import { FailureCode } from '@funny/shared/runner-v2/common';

import { log } from '../../lib/logger.js';
import { isNumber, isString } from '../../lib/value-guards.js';
import { handleDataMessageWithAck } from '../data-handler.js';
import type { RunnerGrpcConfig } from './config.js';
import {
  SqlOperationIdempotencyStore,
  type OperationIdempotencyStore,
} from './operation-idempotency.js';
import type {
  RunnerGrpcCall,
  RunnerGrpcCallContext,
  RunnerGrpcHandler,
} from './runner-grpc-server.js';
import type { RunnerGrpcSessionRegistry } from './session-registry.js';
import { encodeStruct, type WireStruct } from './struct-codec.js';
import { observeRunnerGrpc } from './transport-observability.js';

/**
 * An `OperationsRequest` as proto-loader decodes it: the envelope fields, and
 * the request message under its operation's field name. Each operation message
 * is plain JSON (longs as strings, enums as numbers; operations.proto has no
 * bytes fields), with its `google.protobuf.Struct` fields still in wire form.
 */
type WireRequest = {
  operation?: string;
  session?: { sessionEpoch?: string | number | bigint };
  metadata?: {
    correlationId?: string;
    deadline?: { seconds?: string | number | bigint; nanos?: number };
    idempotencyKey?: string;
  };
} & { [K in DataOperationKind]?: JsonObject };

/** `OperationSuccess`, one case of its `result` oneof. */
type OperationSuccessWire =
  | {
      threadMessages: {
        messages: WireStruct[];
        hasMore: boolean;
        hasMoreAfter: boolean;
        total?: string;
        windowStart?: string;
        leadingUserMessage?: WireStruct;
      };
    }
  | {
      toolCall: {
        id?: string;
        name?: string | null;
        input?: string | null;
        output?: string | null;
      };
    }
  | { thread: { value?: WireStruct } }
  | { insertedRecord: { id: string } }
  | { deletedRecords: { count: string } }
  | { operationResponse: WireStruct };

/** `OperationsResponse` as written to the stream. */
interface OperationsResponseWire {
  session: { sessionEpoch: string };
  correlationId: string;
  success?: OperationSuccessWire;
  failure?: { code: FailureCode; message: string; retryable: boolean };
}

export interface OperationExecution {
  /** The request, checked against its operation's input schema. */
  request: CheckedDataRequest;
  /**
   * Aborted when the stream closes and, for a read, at its deadline. The deadline
   * of a persistent mutation does not abort it: a write is not stopped halfway.
   */
  signal: AbortSignal;
  /** Whether the session that accepted the operation is still the runner's active one. */
  sessionCurrent: () => boolean;
}

/**
 * What a data operation answers: a `data:*` response record (`{ success: false,
 * error }` on failure), or nothing for a plain ack.
 */
export type OperationOutcome = object | null | undefined;

export interface OperationsHandlerOptions {
  execute?: (
    context: RunnerGrpcCallContext,
    operation: OperationExecution,
  ) => Promise<OperationOutcome>;
  idempotency?: OperationIdempotencyStore;
  now?: () => number;
}

// Runtime correlation IDs come from nanoid, whose URL-safe alphabet may put
// '-' or '_' in the first position.
const CORRELATION_ID_PATTERN = /^[A-Za-z0-9_-][A-Za-z0-9._:-]{0,127}$/;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-][A-Za-z0-9._:-]{0,255}$/;

/**
 * The operation a request carries: the one its `operation` field names (set by
 * proto-loader for a oneof), else the first operation field it has a value for.
 * A name that is not a declared operation (a prototype name included) is none.
 */
function requestedOperation(request: WireRequest): AnyDataOperation | undefined {
  if (isString(request.operation)) return dataOperationOfKind(request.operation);
  return DATA_OPERATIONS.find((operation) => request[operation.kind] !== undefined);
}

/** The response types of the lookups that declare `notFound` as `entity`. */
function lookupResponses(entity: 'thread' | 'toolCall'): ReadonlySet<string> {
  return new Set(
    DATA_OPERATIONS.filter((operation) => operation.notFound === entity).map(
      (operation) => `${operation.name}_response`,
    ),
  );
}

// Single-entity lookups whose empty result maps to NOT_FOUND. Only the
// operations that declare `notFound` are: a message page or a list is a
// success when it is empty.
const THREAD_LOOKUP_RESPONSES = lookupResponses('thread');
const TOOL_CALL_LOOKUP_RESPONSES = lookupResponses('toolCall');

function isMissingLookup(result: any): boolean {
  if (THREAD_LOOKUP_RESPONSES.has(result?.type)) return !result.thread;
  if (TOOL_CALL_LOOKUP_RESPONSES.has(result?.type)) return !result.toolCall;
  return false;
}

function failure(
  epoch: bigint,
  correlationId: string,
  code: FailureCode,
  message: string,
  retryable = false,
): OperationsResponseWire {
  return {
    session: { sessionEpoch: epoch.toString() },
    correlationId,
    failure: { code, message, retryable },
  };
}

function success(epoch: bigint, correlationId: string, result: any): OperationsResponseWire {
  let payload: OperationSuccessWire;
  if (result?.type === 'data:get_thread_messages_response') {
    payload = {
      threadMessages: {
        messages: (result.messages ?? []).map(encodeStruct),
        hasMore: !!result.hasMore,
        hasMoreAfter: !!result.hasMoreAfter,
        total: result.total !== undefined ? String(result.total) : undefined,
        windowStart: result.windowStart !== undefined ? String(result.windowStart) : undefined,
        leadingUserMessage: result.leadingUserMessage
          ? encodeStruct(result.leadingUserMessage)
          : undefined,
      },
    };
  } else if (
    result?.type === 'data:get_tool_call_response' ||
    result?.type === 'data:find_tool_call_response'
  ) {
    payload = { toolCall: result.toolCall ?? {} };
  } else if (result?.type?.startsWith('data:get_thread')) {
    payload = { thread: { value: result.thread ? encodeStruct(result.thread) : undefined } };
  } else if (isString(result?.messageId)) {
    payload = { insertedRecord: { id: result.messageId } };
  } else if (isString(result?.toolCallId)) {
    payload = { insertedRecord: { id: result.toolCallId } };
  } else if (isString(result?.commentId)) {
    payload = { insertedRecord: { id: result.commentId } };
  } else if (isNumber(result?.deletedCount)) {
    payload = { deletedRecords: { count: String(result.deletedCount) } };
  } else {
    payload = { operationResponse: encodeStruct(result ?? { success: true }) };
  }
  return { session: { sessionEpoch: epoch.toString() }, correlationId, success: payload };
}

function deadlineMs(request: WireRequest): number | null {
  const deadline = request.metadata?.deadline;
  if (isString(deadline)) {
    const value = Date.parse(deadline);
    return Number.isFinite(value) ? value : null;
  }
  if (!deadline?.seconds) return null;
  try {
    return Number(BigInt(deadline.seconds) * 1000n) + Math.floor((deadline.nanos ?? 0) / 1_000_000);
  } catch {
    return null;
  }
}

export function createOperationsHandler(
  config: RunnerGrpcConfig,
  sessions: RunnerGrpcSessionRegistry,
  options: OperationsHandlerOptions = {},
): RunnerGrpcHandler {
  const now = options.now ?? Date.now;
  const execute =
    options.execute ??
    ((context: RunnerGrpcCallContext, operation: OperationExecution) =>
      handleDataMessageWithAck(
        context.principal.runnerId,
        context.principal.userId,
        operation.request,
        { sessionCurrent: operation.sessionCurrent },
      ));
  const idempotency =
    options.idempotency ??
    new SqlOperationIdempotencyStore({ retentionMs: config.idempotencyRetentionMs });

  return (call: RunnerGrpcCall, context: RunnerGrpcCallContext) => {
    const active = new Set<AbortController>();
    let pending = 0;
    let closed = false;
    const cancelAll = () => {
      if (closed) return;
      closed = true;
      for (const controller of active) controller.abort('operations stream closed');
      active.clear();
    };
    call.once('cancelled', cancelAll);
    call.once('close', cancelAll);
    call.once('error', cancelAll);

    call.on('data', (request: WireRequest) => {
      void (async () => {
        const startedAt = now();
        const correlationId = request.metadata?.correlationId ?? '';
        let epoch: bigint;
        try {
          epoch = BigInt(request.session?.sessionEpoch ?? 0);
        } catch {
          epoch = 0n;
        }
        const operation = requestedOperation(request);
        const sendFailure = (code: FailureCode, message: string, retryable = false) => {
          if (!closed) call.write(failure(epoch, correlationId, code, message, retryable));
          observeRunnerGrpc({
            event: 'operation-failed',
            streamClass: 'operations',
            status: FailureCode[code] ?? String(code),
            runnerId: context.principal.runnerId,
            correlationId,
            sessionEpoch: epoch,
            queueDepth: pending,
            latencyMs: Math.max(0, now() - startedAt),
          });
        };

        if (!CORRELATION_ID_PATTERN.test(correlationId)) {
          sendFailure(FailureCode.INVALID_ARGUMENT, 'a valid operation correlation ID is required');
          return;
        }
        if (!sessions.isActive(context.principal.runnerId, epoch)) {
          sendFailure(FailureCode.UNAVAILABLE, 'runner session is not active', true);
          return;
        }
        const expiresAt = deadlineMs(request);
        if (expiresAt === null) {
          sendFailure(FailureCode.INVALID_ARGUMENT, 'an operation deadline is required');
          return;
        }
        if (expiresAt <= now()) {
          sendFailure(FailureCode.DEADLINE_EXCEEDED, 'operation deadline exceeded', true);
          return;
        }
        if (!operation) {
          sendFailure(FailureCode.INVALID_ARGUMENT, 'operation is not allowed');
          return;
        }
        const kind = operation.kind;
        // Checked before the idempotency store, the guards and the handler: a
        // request that does not match never becomes an accepted mutation.
        const checked = checkDataRequest(operation, request[kind] ?? {}, context.principal.userId);
        if (!checked.ok) {
          // Field paths only: a request can carry message content or a secret.
          log.warn('Runner gRPC operation request does not match its declared shape', {
            namespace: 'runner-grpc',
            runnerId: context.principal.runnerId,
            correlationId,
            operation: operation.name,
            issues: checked.issues,
          });
          sendFailure(
            FailureCode.INVALID_ARGUMENT,
            `operation request does not match ${operation.name}`,
          );
          return;
        }
        const dataRequest = checked.request;
        const sessionCurrent = () => sessions.isActive(context.principal.runnerId, epoch);
        const idempotencyKey = request.metadata?.idempotencyKey;
        const persistentMutation = operation.persistent;
        if (
          persistentMutation &&
          (!isString(idempotencyKey) || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey))
        ) {
          sendFailure(
            FailureCode.INVALID_ARGUMENT,
            'a valid idempotency key is required for persistent mutations',
          );
          return;
        }
        if (pending >= config.maxPendingOperations) {
          sendFailure(FailureCode.RESOURCE_EXHAUSTED, 'pending operation limit exceeded', true);
          return;
        }

        pending += 1;
        const controller = new AbortController();
        active.add(controller);
        const deadline = new AbortController();
        const remainingMs = Math.max(1, expiresAt - now());
        const timer = setTimeout(() => {
          deadline.abort('operation deadline exceeded');
          if (!persistentMutation) controller.abort('operation deadline exceeded');
        }, remainingMs);
        timer.unref();
        // Ends the wait for the work, not the work itself.
        const waitSignal = AbortSignal.any([controller.signal, deadline.signal]);
        let workSettled: Promise<void> | undefined;
        const track = <T>(work: Promise<T>): Promise<T> => {
          const settled = () => undefined;
          workSettled = work.then(settled, settled);
          return work;
        };
        try {
          let operationResult: OperationOutcome;
          if (persistentMutation) {
            const execution = idempotency.execute(
              {
                runnerId: context.principal.runnerId,
                operationKind: kind,
                idempotencyKey: idempotencyKey!,
                request: request[kind],
              },
              () =>
                execute(context, {
                  request: dataRequest,
                  signal: controller.signal,
                  sessionCurrent,
                }),
            );
            const result = await runAsync(() => track(execution), { signal: waitSignal });
            if (closed) return;
            if (result.kind === 'conflict') {
              sendFailure(
                FailureCode.CONFLICT,
                'idempotency key was reused with a different request',
              );
              return;
            }
            if (result.kind === 'in_progress') {
              sendFailure(FailureCode.UNAVAILABLE, 'operation outcome is not available yet', true);
              return;
            }
            operationResult = result.outcome;
          } else {
            const execution = execute(context, {
              request: dataRequest,
              signal: controller.signal,
              sessionCurrent,
            });
            operationResult = await runAsync(() => track(execution), { signal: waitSignal });
            if (closed) return;
          }
          // SAFETY: names only the two fields read below; optional chaining yields undefined for
          // nullish values, primitives and objects that lack them.
          const reported = operationResult as
            | { success?: unknown; error?: unknown }
            | null
            | undefined;
          if (!sessions.isActive(context.principal.runnerId, epoch)) {
            sendFailure(FailureCode.UNAVAILABLE, 'runner session was superseded', true);
          } else if (reported?.success === false) {
            const operationError = String(reported?.error ?? 'runner operation failed');
            sendFailure(
              operationError === 'Forbidden' ? FailureCode.PERMISSION_DENIED : FailureCode.INTERNAL,
              operationError === 'Forbidden' ? 'operation is not authorized' : operationError,
            );
          } else if (isMissingLookup(operationResult)) {
            sendFailure(FailureCode.NOT_FOUND, 'authorized resource was not found');
          } else {
            call.write(success(epoch, correlationId, operationResult));
            observeRunnerGrpc({
              event: 'operation-completed',
              streamClass: 'operations',
              status: 'ok',
              runnerId: context.principal.runnerId,
              correlationId,
              sessionEpoch: epoch,
              queueDepth: pending,
              latencyMs: Math.max(0, now() - startedAt),
            });
          }
        } catch (error) {
          if (closed) return;
          // A closed stream returned above, so only the timer can have aborted it.
          // The clock is not asked again: a timer may fire just before `expiresAt`.
          if (deadline.signal.aborted) {
            sendFailure(FailureCode.DEADLINE_EXCEEDED, 'operation deadline exceeded', true);
          } else {
            sendFailure(FailureCode.INTERNAL, 'operation failed');
          }
          log.warn('Runner gRPC operation did not complete', {
            namespace: 'runner-grpc',
            runnerId: context.principal.runnerId,
            correlationId,
            operation: kind,
            errorType: error instanceof Error ? error.name : 'unknown',
          });
        } finally {
          clearTimeout(timer);
          // The slot counts running work, so an answered deadline does not free it.
          // An operation that was not aborted has already settled.
          if (waitSignal.aborted) await workSettled;
          active.delete(controller);
          pending -= 1;
        }
      })();
    });
  };
}
