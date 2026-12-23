import type { AppRouter } from '@funny/api';
import { TRPC_PATH } from '@funny/api/path';
import type { DomainError } from '@funny/shared/errors';
import { createTRPCClient, TRPCClientError, type TRPCLink } from '@trpc/client';
import { observable } from '@trpc/server/observable';
import { ResultAsync } from 'neverthrow';

import i18n from '@/i18n/config';

import { request } from './_core';

/** A `request()` failure, carried through tRPC's observable to `trpcCall`. */
class RequestFailure extends Error {
  constructor(readonly domainError: DomainError) {
    super(domainError.message);
    this.name = 'RequestFailure';
  }
}

/** A tRPC response body: anything else (a proxy page, a REST answer) has no `result`. */
function hasResult(value: unknown): value is { result: { data: unknown } } {
  return !!value && typeof value === 'object' && 'result' in value;
}

/**
 * tRPC's own 404 for a path its router does not have (a procedure's "not found"
 * has the procedure's message). This client ships with its server's router, so
 * the server is an older build that was not restarted or deployed: say so,
 * instead of an error that reads as a failure of the feature.
 */
function explainMissingProcedure(error: DomainError): DomainError {
  if (error.type !== 'NOT_FOUND' || !error.message.startsWith('No procedure found on path')) {
    return error;
  }
  return {
    ...error,
    friendlyMessage: i18n.t('errors.serverOutdated', {
      defaultValue:
        'This page needs something this server does not have yet: the server runs an older version of funny. Restart or update the server, then try again.',
    }),
  };
}

/**
 * Sends each procedure call through `request()`, so auth, telemetry, the
 * circuit breaker, endpoint selection and cancellation apply exactly as for
 * REST calls. One HTTP request per call (no batching) and plain JSON (no
 * transformer), so the wire format matches the REST bodies.
 */
const requestLink: TRPCLink<AppRouter> =
  () =>
  ({ op }) =>
    observable((observer) => {
      if (op.type === 'subscription') {
        observer.error(TRPCClientError.from(new Error('Subscriptions are not supported')));
        return () => undefined;
      }
      const input =
        op.input === undefined ? '' : `?input=${encodeURIComponent(JSON.stringify(op.input))}`;
      const call =
        op.type === 'query'
          ? request<{ result: { data: unknown } }>(`${TRPC_PATH}/${op.path}${input}`, {
              signal: op.signal ?? undefined,
            })
          : request<{ result: { data: unknown } }>(`${TRPC_PATH}/${op.path}`, {
              method: 'POST',
              body: op.input === undefined ? undefined : JSON.stringify(op.input),
              signal: op.signal ?? undefined,
            });
      void call.match(
        (response) => {
          // A body without `result` (a proxy page, a REST answer) must fail the
          // call: throwing here would leave it pending forever.
          if (!hasResult(response)) {
            observer.error(
              TRPCClientError.from(
                new RequestFailure({
                  type: 'INTERNAL',
                  message: `Malformed response from ${op.path}`,
                }),
              ),
            );
            return;
          }
          observer.next({ result: { type: 'data', data: response.result.data } });
          observer.complete();
        },
        (error) =>
          observer.error(TRPCClientError.from(new RequestFailure(explainMissingProcedure(error)))),
      );
      return () => undefined;
    });

/** Typed procedures of the server-answered API (`@funny/api`). Call them through `trpcCall`. */
export const trpc = createTRPCClient<AppRouter>({ links: [requestLink] });

function toDomainError(cause: unknown): DomainError {
  const failure = cause instanceof TRPCClientError ? cause.cause : cause;
  if (failure instanceof RequestFailure) return failure.domainError;
  return { type: 'INTERNAL', message: cause instanceof Error ? cause.message : String(cause) };
}

/** Runs a procedure call and returns it as a `ResultAsync`, like every other API function. */
export function trpcCall<T>(call: () => Promise<T>): ResultAsync<T, DomainError> {
  return ResultAsync.fromPromise(call(), toDomainError);
}
