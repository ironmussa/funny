import { runAsync } from '@funny/shared/async';
import type { CheckedDataRequest } from '@funny/shared/runner-data-operations';
import { FailureCode } from '@funny/shared/runner-v2/common';

import { log } from '../../lib/logger.js';
import { handleDataMessageWithAck } from '../data-handler.js';
import type { RunnerGrpcConfig } from './config.js';
import { admitOperation, type AcceptedOperation, type WireRequest } from './operation-admission.js';
import {
  answerOfError,
  answerOfResult,
  type OperationAnswer,
  type OperationOutcome,
} from './operation-answer.js';
import {
  SqlOperationIdempotencyStore,
  type IdempotencyExecution,
  type OperationIdempotencyStore,
} from './operation-idempotency.js';
import type {
  RunnerGrpcCall,
  RunnerGrpcCallContext,
  RunnerGrpcHandler,
} from './runner-grpc-server.js';
import type { RunnerGrpcSessionRegistry } from './session-registry.js';
import { observeRunnerGrpc } from './transport-observability.js';

export type { OperationOutcome } from './operation-answer.js';

/** `OperationsResponse` as written to the stream. */
type OperationsResponseWire = {
  session: { sessionEpoch: string };
  correlationId: string;
} & OperationAnswer;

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

export interface OperationsHandlerOptions {
  execute?: (
    context: RunnerGrpcCallContext,
    operation: OperationExecution,
  ) => Promise<OperationOutcome>;
  idempotency?: OperationIdempotencyStore;
  now?: () => number;
}

const DEADLINE_REASON = 'operation deadline exceeded';

/** The session epoch a request names; 0, which is never active, when it names none. */
function requestedEpoch(request: WireRequest): bigint {
  try {
    return BigInt(request.session?.sessionEpoch ?? 0);
  } catch {
    return 0n;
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

  /** Starts an accepted operation; a persistent mutation goes through the idempotency store. */
  const startWork = async (
    context: RunnerGrpcCallContext,
    accepted: AcceptedOperation,
    signal: AbortSignal,
    sessionCurrent: () => boolean,
  ): Promise<IdempotencyExecution<OperationOutcome>> => {
    const run = () => execute(context, { request: accepted.request, signal, sessionCurrent });
    if (accepted.idempotencyKey === null) return { kind: 'executed', outcome: await run() };
    return idempotency.execute(
      {
        runnerId: context.principal.runnerId,
        operationKind: accepted.kind,
        idempotencyKey: accepted.idempotencyKey,
        request: accepted.message,
      },
      run,
    );
  };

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

    /** Takes a slot, runs the operation, answers it once and frees the slot. */
    const runAccepted = async (
      accepted: AcceptedOperation,
      correlationId: string,
      sessionCurrent: () => boolean,
      send: (answer: OperationAnswer) => void,
    ) => {
      pending += 1;
      const controller = new AbortController();
      active.add(controller);
      const deadline = new AbortController();
      const timer = setTimeout(
        () => {
          deadline.abort(DEADLINE_REASON);
          if (accepted.idempotencyKey === null) controller.abort(DEADLINE_REASON);
        },
        Math.max(1, accepted.expiresAt - now()),
      );
      timer.unref();
      const work = startWork(context, accepted, controller.signal, sessionCurrent);
      const settled = work.then(
        () => undefined,
        () => undefined,
      );
      // Ends the wait for the work, not the work itself.
      const waitSignal = AbortSignal.any([controller.signal, deadline.signal]);
      const answerWork = async (): Promise<OperationAnswer> => {
        try {
          return answerOfResult(await runAsync(() => work, { signal: waitSignal }), sessionCurrent);
        } catch (error) {
          if (!closed) {
            log.warn('Runner gRPC operation did not complete', {
              namespace: 'runner-grpc',
              runnerId: context.principal.runnerId,
              correlationId,
              operation: accepted.kind,
              errorType: error instanceof Error ? error.name : 'unknown',
            });
          }
          // On an open stream only the timer ends the wait. The clock is not asked
          // again: a timer may fire just before `expiresAt`.
          return answerOfError(deadline.signal.aborted);
        }
      };
      try {
        const answer = await answerWork();
        if (!closed) send(answer);
      } finally {
        clearTimeout(timer);
        // The slot counts running work, so an answered deadline does not free it.
        // An operation whose wait was not ended has already settled.
        if (waitSignal.aborted) await settled;
        active.delete(controller);
        pending -= 1;
      }
    };

    const receive = async (request: WireRequest) => {
      const startedAt = now();
      const correlationId = request.metadata?.correlationId ?? '';
      const epoch = requestedEpoch(request);
      const { runnerId, userId } = context.principal;
      const sessionCurrent = () => sessions.isActive(runnerId, epoch);
      const send = (answer: OperationAnswer) => {
        const response: OperationsResponseWire = {
          session: { sessionEpoch: epoch.toString() },
          correlationId,
          ...answer,
        };
        if (!closed) call.write(response);
        const code = answer.failure?.code;
        observeRunnerGrpc({
          event: code === undefined ? 'operation-completed' : 'operation-failed',
          streamClass: 'operations',
          status: code === undefined ? 'ok' : (FailureCode[code] ?? String(code)),
          runnerId,
          correlationId,
          sessionEpoch: epoch,
          queueDepth: pending,
          latencyMs: Math.max(0, now() - startedAt),
        });
      };

      const admitted = admitOperation(request, {
        runnerId,
        userId,
        correlationId,
        sessionCurrent,
        now,
        pending,
        maxPending: config.maxPendingOperations,
      });
      if (admitted.isErr()) send({ failure: admitted.error });
      else await runAccepted(admitted.value, correlationId, sessionCurrent, send);
    };

    call.on('data', (request: WireRequest) => void receive(request));
  };
}
