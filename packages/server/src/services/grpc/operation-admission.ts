import type { JsonObject } from '@bufbuild/protobuf';
import {
  DATA_OPERATIONS,
  checkDataRequest,
  dataOperationOfKind,
  type AnyDataOperation,
  type CheckedDataRequest,
  type DataOperationKind,
} from '@funny/shared/runner-data-operations';
import { FailureCode } from '@funny/shared/runner-v2/common';
import { err, ok, type Result } from 'neverthrow';

import { log } from '../../lib/logger.js';
import { isString } from '../../lib/value-guards.js';
import { deadlineFailure, operationFailure, type OperationFailure } from './operation-answer.js';

/**
 * An `OperationsRequest` as proto-loader decodes it: the envelope fields, and
 * the request message under its operation's field name. Each operation message
 * is plain JSON (longs as strings, enums as numbers; operations.proto has no
 * bytes fields), with its `google.protobuf.Struct` fields still in wire form.
 */
export type WireRequest = {
  operation?: string;
  session?: { sessionEpoch?: string | number | bigint };
  metadata?: {
    correlationId?: string;
    deadline?: { seconds?: string | number | bigint; nanos?: number };
    idempotencyKey?: string;
  };
} & { [K in DataOperationKind]?: JsonObject };

/** An operation that passed every check and may take a slot. */
export interface AcceptedOperation {
  kind: DataOperationKind;
  /** The request, checked against its operation's input schema. */
  request: CheckedDataRequest;
  /** The request message as it arrived: its fingerprint pins the idempotency key. */
  message: JsonObject | undefined;
  /** Set for a persistent mutation only. */
  idempotencyKey: string | null;
  expiresAt: number;
}

/** What the checks read besides the request. */
interface AdmissionContext {
  runnerId: string;
  userId: string | null;
  correlationId: string;
  sessionCurrent: () => boolean;
  now: () => number;
  pending: number;
  maxPending: number;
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

/** The deadline of a request whose envelope is in order. */
function admitEnvelope(
  request: WireRequest,
  context: AdmissionContext,
): Result<number, OperationFailure> {
  if (!CORRELATION_ID_PATTERN.test(context.correlationId)) {
    return err(
      operationFailure(
        FailureCode.INVALID_ARGUMENT,
        'a valid operation correlation ID is required',
      ),
    );
  }
  if (!context.sessionCurrent()) {
    return err(operationFailure(FailureCode.UNAVAILABLE, 'runner session is not active', true));
  }
  const expiresAt = deadlineMs(request);
  if (expiresAt === null) {
    return err(operationFailure(FailureCode.INVALID_ARGUMENT, 'an operation deadline is required'));
  }
  return expiresAt <= context.now() ? err(deadlineFailure()) : ok(expiresAt);
}

/** The request against the shape its operation declares. */
function admitMessage(
  operation: AnyDataOperation,
  message: JsonObject | undefined,
  context: AdmissionContext,
): Result<CheckedDataRequest, OperationFailure> {
  const checked = checkDataRequest(operation, message ?? {}, context.userId);
  if (checked.ok) return ok(checked.request);
  // Field paths only: a request can carry message content or a secret.
  log.warn('Runner gRPC operation request does not match its declared shape', {
    namespace: 'runner-grpc',
    runnerId: context.runnerId,
    correlationId: context.correlationId,
    operation: operation.name,
    issues: checked.issues,
  });
  return err(
    operationFailure(
      FailureCode.INVALID_ARGUMENT,
      `operation request does not match ${operation.name}`,
    ),
  );
}

/** The key of a persistent mutation, null for any other operation. */
function admitIdempotencyKey(
  operation: AnyDataOperation,
  request: WireRequest,
): Result<string | null, OperationFailure> {
  if (!operation.persistent) return ok(null);
  const key = request.metadata?.idempotencyKey;
  if (isString(key) && IDEMPOTENCY_KEY_PATTERN.test(key)) return ok(key);
  return err(
    operationFailure(
      FailureCode.INVALID_ARGUMENT,
      'a valid idempotency key is required for persistent mutations',
    ),
  );
}

/**
 * Every check made before an operation takes a slot. They come before the
 * idempotency store, the guards and the handler: a request that does not match
 * its shape never becomes an accepted mutation.
 */
export function admitOperation(
  request: WireRequest,
  context: AdmissionContext,
): Result<AcceptedOperation, OperationFailure> {
  return admitEnvelope(request, context).andThen((expiresAt) => {
    const operation = requestedOperation(request);
    if (!operation) {
      return err(operationFailure(FailureCode.INVALID_ARGUMENT, 'operation is not allowed'));
    }
    const { kind } = operation;
    const message = request[kind];
    return admitMessage(operation, message, context).andThen((checked) =>
      admitIdempotencyKey(operation, request).andThen((idempotencyKey) =>
        context.pending >= context.maxPending
          ? err(
              operationFailure(
                FailureCode.RESOURCE_EXHAUSTED,
                'pending operation limit exceeded',
                true,
              ),
            )
          : ok({ kind, request: checked, message, idempotencyKey, expiresAt }),
      ),
    );
  });
}
