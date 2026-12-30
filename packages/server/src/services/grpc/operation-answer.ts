import { DATA_OPERATIONS } from '@funny/shared/runner-data-operations';
import { FailureCode } from '@funny/shared/runner-v2/common';

import { isNumber, isString } from '../../lib/value-guards.js';
import type { IdempotencyExecution } from './operation-idempotency.js';
import { encodeStruct, type WireStruct } from './struct-codec.js';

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

export interface OperationFailure {
  code: FailureCode;
  message: string;
  retryable: boolean;
}

/** `OperationsResponse` without its envelope: one of the two is set. */
export type OperationAnswer =
  | { success: OperationSuccessWire; failure?: undefined }
  | { success?: undefined; failure: OperationFailure };

/**
 * What a data operation answers: a `data:*` response record (`{ success: false,
 * error }` on failure), or nothing for a plain ack.
 */
export type OperationOutcome = object | null | undefined;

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

export function operationFailure(
  code: FailureCode,
  message: string,
  retryable = false,
): OperationFailure {
  return { code, message, retryable };
}

export function deadlineFailure(): OperationFailure {
  return operationFailure(FailureCode.DEADLINE_EXCEEDED, 'operation deadline exceeded', true);
}

function success(result: any): OperationSuccessWire {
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
  return payload;
}

/** The fields a failed operation's response record has. */
interface ReportedOutcome {
  success?: unknown;
  error?: unknown;
}

/** Why an outcome is not a success, if it is not. */
function outcomeFailure(reported: ReportedOutcome | null | undefined): OperationFailure | null {
  if (reported?.success === false) {
    const error = String(reported.error ?? 'runner operation failed');
    return error === 'Forbidden'
      ? operationFailure(FailureCode.PERMISSION_DENIED, 'operation is not authorized')
      : operationFailure(FailureCode.INTERNAL, error);
  }
  return isMissingLookup(reported)
    ? operationFailure(FailureCode.NOT_FOUND, 'authorized resource was not found')
    : null;
}

/** The answer to work that settled with a result. */
export function answerOfResult(
  result: IdempotencyExecution<OperationOutcome>,
  sessionCurrent: () => boolean,
): OperationAnswer {
  if (result.kind === 'conflict') {
    return {
      failure: operationFailure(
        FailureCode.CONFLICT,
        'idempotency key was reused with a different request',
      ),
    };
  }
  if (result.kind === 'in_progress') {
    return {
      failure: operationFailure(
        FailureCode.UNAVAILABLE,
        'operation outcome is not available yet',
        true,
      ),
    };
  }
  if (!sessionCurrent()) {
    return {
      failure: operationFailure(FailureCode.UNAVAILABLE, 'runner session was superseded', true),
    };
  }
  const failure = outcomeFailure(result.outcome);
  return failure ? { failure } : { success: success(result.outcome) };
}

/** The answer to an operation without a result: its deadline passed, or its work failed. */
export function answerOfError(deadlineExceeded: boolean): OperationAnswer {
  return {
    failure: deadlineExceeded
      ? deadlineFailure()
      : operationFailure(FailureCode.INTERNAL, 'operation failed'),
  };
}
