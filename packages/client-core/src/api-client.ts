import { isJsonObject, type JsonObject, type JsonValue } from '@funny/shared/json';

import type { EndpointPolicy } from './endpoint-policy';
import type { ClientCancellation, TransportService } from './platform';

export type ApiErrorType =
  | 'NOT_FOUND'
  | 'BAD_REQUEST'
  | 'FORBIDDEN'
  | 'PROCESS_ERROR'
  | 'CONFLICT'
  | 'INTERNAL';

export interface ApiClientError {
  type: ApiErrorType;
  message: string;
  friendlyMessage?: string;
  exitCode?: number;
  stderr?: string;
  /** The server's machine-readable reason (`{ error, code }`), e.g. `worktree-missing`. */
  code?: string;
}

export interface ApiRequestInit {
  method?: string;
  headers?: Readonly<Record<string, string>>;
  body?: string;
  cancellation?: ClientCancellation;
}

export interface ApiSpan {
  traceparent: string;
  end(status?: 'OK' | 'ERROR', errorMessage?: string): void;
}

export interface ApiTelemetry {
  reportFailure?(failure: {
    kind: 'http' | 'network';
    method: string;
    path: string;
    projectId?: string;
    status: number;
    error: string;
    durationMs: number;
    traceparent: string;
  }): void;
  startSpan(name: string, options: { attributes: Record<string, string | number> }): ApiSpan;
  metric(
    name: string,
    value: number,
    options: { type: 'gauge'; unit: string; attributes: Record<string, string> },
  ): void;
}

export interface CircuitBreakerActions {
  snapshot(): { state: 'closed' | 'open' | 'half-open' };
  recordFailure(): void;
  recordSuccess(): void;
}

export interface ApiClientDependencies {
  transport: TransportService;
  endpointPolicy: EndpointPolicy;
  clock(): number;
  telemetry: ApiTelemetry;
  circuitBreaker: CircuitBreakerActions;
  onUnauthorized(path: string): void;
  networkFriendlyMessage(): string;
  /**
   * Runs `callback` in the next task, after the caller's synchronous handling of
   * a response. Used to measure how long handling a response blocks the main
   * thread; without it that metric is not recorded.
   */
  nextTask?(callback: () => void): void;
}

/** Handling a response for at least this long is reported (a long task). */
export const SLOW_RESPONSE_HANDLING_MS = 50;

export interface ApiClient {
  request<T>(path: string, init?: ApiRequestInit): Promise<T>;
}

/**
 * The profile read is how the client probes its session at startup: its 401
 * means "signed out", not "session expired", so it must not trigger the
 * unauthorized handler. REST and tRPC spell it differently.
 */
function isSessionProbe(pathname: string): boolean {
  return pathname === '/profile' || pathname === '/trpc/profile.get';
}

/**
 * Replace ID-like path segments with `:id` so metric attributes have bounded
 * cardinality (tens of route templates instead of thousands of raw paths).
 * Strips the query string first. A segment is treated as an ID when it is at
 * least 8 characters and contains a digit — that catches CUIDs, UUIDs, nanoids
 * and similar identifiers while leaving named segments (`threads`, `diff`, …)
 * unchanged.
 */
export function normalizeRoute(raw: string): string {
  const path = raw.split('?')[0];
  return path
    .split('/')
    .map((s) => (s.length >= 8 && /\d/.test(s) ? ':id' : s))
    .join('/');
}

function isGitDiffReadRequest(method: string, path: string): boolean {
  if (method !== 'GET') return false;
  const pathname = path.split('?')[0];
  return /^\/git\/(?:project\/[^/]+|[^/]+)\/diff(?:\/|$)/.test(pathname);
}

/** Any non-null object can be read for `.name` (a thrown abort is a DOMException or a plain object). */
function hasName(value: unknown): value is { name?: unknown } {
  return typeof value === 'object' && value !== null;
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number';
}

function isThrownApiError(value: unknown): value is { type: unknown; message: unknown } {
  return value !== null && typeof value === 'object' && 'type' in value && 'message' in value;
}

function parseBody(text: string): JsonObject {
  if (!text) return {};
  try {
    const value: JsonValue = JSON.parse(text);
    return isJsonObject(value) ? value : {};
  } catch {
    return {};
  }
}

/**
 * A tRPC procedure answers `{ error: { message, friendlyMessage?, data: { httpStatus } } }`
 * where a REST route answers `{ error: string, friendlyMessage? }`; read both the same way.
 */
function flattenTrpcError(body: JsonObject): JsonObject {
  const error = body.error;
  if (!isJsonObject(error) || !isString(error.message)) return body;
  const { data } = error;
  if (!isJsonObject(data) || !isNumber(data.httpStatus)) return body;
  return isString(error.friendlyMessage)
    ? { error: error.message, friendlyMessage: error.friendlyMessage }
    : { error: error.message };
}

function httpErrorMessage(body: JsonObject, status: number): string {
  const rawError = body.error;
  if (isString(rawError) && rawError.length > 0) return rawError;
  return rawError ? JSON.stringify(rawError) : `HTTP ${status}`;
}

/** HTTP status → the error type it reports (others fall back on the status class). */
interface HttpStatusTypes {
  readonly [status: number]: ApiErrorType;
}

const HTTP_STATUS_TYPES: HttpStatusTypes = {
  404: 'NOT_FOUND',
  403: 'FORBIDDEN',
  409: 'CONFLICT',
};

/** The error thrown for a non-OK HTTP response. */
function httpError(body: JsonObject, status: number, message: string): ApiClientError {
  if (body.stderr || body.exitCode != null) return processError(body, message);
  return statusError(body, status, message);
}

/** A failed process the server ran: its exit code and stderr. */
function processError(body: JsonObject, message: string): ApiClientError {
  return {
    type: 'PROCESS_ERROR',
    message,
    exitCode: isNumber(body.exitCode) ? body.exitCode : undefined,
    stderr: isString(body.stderr) ? body.stderr : undefined,
  };
}

/** Any other failure, typed by its HTTP status. */
function statusError(body: JsonObject, status: number, message: string): ApiClientError {
  const type = HTTP_STATUS_TYPES[status] ?? (status >= 500 ? 'INTERNAL' : 'BAD_REQUEST');
  const error: ApiClientError = { type, message };
  // A server message written for the user replaces the generic per-type text.
  if (isString(body.friendlyMessage) && body.friendlyMessage.length > 0) {
    error.friendlyMessage = body.friendlyMessage;
  }
  if (isString(body.code) && body.code.length > 0) error.code = body.code;
  return error;
}

function asApiError(cause: unknown): ApiClientError {
  if (isThrownApiError(cause)) {
    // SAFETY: the only objects with `type` and `message` that reach this catch are the
    // ApiClientError values this client throws itself (httpError and the network branch).
    return cause as ApiClientError;
  }
  return { type: 'INTERNAL', message: String(cause) };
}

export function createApiClient(dependencies: ApiClientDependencies): ApiClient {
  // One connection drop fails every request in flight at that moment (a thread
  // switch fires several in parallel). Count that burst as a single failure:
  // a request only counts if it started after the last counted failure, so a
  // real outage still opens the circuit after `failureThreshold` sequential
  // failures, but one blip no longer does.
  let lastCountedFailureAt = Number.NEGATIVE_INFINITY;
  const recordFailure = (startedAt: number): void => {
    if (startedAt <= lastCountedFailureAt) return;
    lastCountedFailureAt = dependencies.clock();
    dependencies.circuitBreaker.recordFailure();
  };

  return {
    async request<T>(path: string, init: ApiRequestInit = {}): Promise<T> {
      const method = init.method ?? 'GET';
      const span = dependencies.telemetry.startSpan('http.client', {
        attributes: { 'http.method': method, 'http.url': path },
      });
      const startedAt = dependencies.clock();
      const reportFailure = (kind: 'http' | 'network', status: number, error: string) => {
        // Keep request bodies, headers, and arbitrary query values out of logs.
        const [pathname, query] = path.split('?');
        try {
          dependencies.telemetry.reportFailure?.({
            kind,
            method,
            path: pathname,
            projectId: new URLSearchParams(query).get('projectId') ?? undefined,
            status,
            error: error.slice(0, 2048),
            durationMs: dependencies.clock() - startedAt,
            traceparent: span.traceparent,
          });
        } catch {
          // A diagnostic sink must never change the request's result.
        }
      };

      if (dependencies.circuitBreaker.snapshot().state === 'open') {
        span.end('ERROR');
        throw {
          type: 'INTERNAL',
          message: 'Server unavailable (circuit open)',
          friendlyMessage: dependencies.networkFriendlyMessage(),
        } satisfies ApiClientError;
      }

      let response;
      try {
        response = await dependencies.transport.request({
          url: `${dependencies.endpointPolicy.apiBase}${path}`,
          method,
          body: init.body,
          cancellation: init.cancellation,
          headers: {
            'Content-Type': 'application/json',
            traceparent: span.traceparent,
            ...init.headers,
          },
        });
      } catch (error) {
        if (init.cancellation?.aborted || (hasName(error) && error.name === 'AbortError')) {
          // Client-initiated cancellations (e.g. superseded git polls) are not
          // transport failures; ending them as ERROR inflates failed-span counts.
          span.end('OK');
          throw { type: 'INTERNAL', message: 'Request aborted' } satisfies ApiClientError;
        }
        span.end('ERROR');
        recordFailure(startedAt);
        reportFailure('network', 0, String(error));
        dependencies.telemetry.metric('http.client.duration', dependencies.clock() - startedAt, {
          type: 'gauge',
          unit: 'ms',
          attributes: { method, path: normalizeRoute(path), status: '0' },
        });
        throw {
          type: 'INTERNAL',
          message: String(error),
          friendlyMessage: dependencies.networkFriendlyMessage(),
        } satisfies ApiClientError;
      }

      dependencies.telemetry.metric('http.client.duration', dependencies.clock() - startedAt, {
        type: 'gauge',
        unit: 'ms',
        attributes: { method, path: normalizeRoute(path), status: String(response.status) },
      });
      if (!response.ok) {
        span.end('ERROR');
        const pathNoQuery = path.split('?')[0];
        if (response.status === 401 && !(method === 'GET' && isSessionProbe(pathNoQuery))) {
          dependencies.onUnauthorized(pathNoQuery);
        }
        if (
          response.status >= 500 &&
          response.status !== 502 &&
          response.status !== 504 &&
          !isGitDiffReadRequest(method, path)
        ) {
          recordFailure(startedAt);
        }
        const responseText = await response.text().catch(() => '');
        const body = flattenTrpcError(parseBody(responseText));
        const message = httpErrorMessage(body, response.status);
        reportFailure('http', response.status, message);
        throw httpError(body, response.status, message);
      }

      span.end('OK');
      dependencies.circuitBreaker.recordSuccess();
      try {
        const responseText = await response.text();
        const parseStartedAt = dependencies.clock();
        // SAFETY: `T` is the response shape the caller declares for this endpoint; the client
        // does not validate response bodies (the server contracts own that shape).
        const value = JSON.parse(responseText) as T;
        recordResponseCost(dependencies, method, path, responseText.length, parseStartedAt);
        return value;
      } catch (error) {
        throw asApiError(error);
      }
    },
  };
}

/**
 * What a successful response costs the main thread, per route: its size, the
 * time to parse it, and (when long) the time until the next task, which is the
 * caller's synchronous handling of the parsed value. Long UI frames start right
 * after a response body is read; these name the route behind them.
 */
function recordResponseCost(
  dependencies: ApiClientDependencies,
  method: string,
  path: string,
  length: number,
  parseStartedAt: number,
): void {
  const parsedAt = dependencies.clock();
  const attributes = { method, route: normalizeRoute(path) };
  try {
    dependencies.telemetry.metric('http.client.response_chars', length, {
      type: 'gauge',
      unit: '{character}',
      attributes,
    });
    dependencies.telemetry.metric('http.client.parse_ms', parsedAt - parseStartedAt, {
      type: 'gauge',
      unit: 'ms',
      attributes,
    });
    dependencies.nextTask?.(() => {
      const handlingMs = dependencies.clock() - parsedAt;
      if (handlingMs < SLOW_RESPONSE_HANDLING_MS) return;
      dependencies.telemetry.metric('http.client.handling_ms', handlingMs, {
        type: 'gauge',
        unit: 'ms',
        attributes,
      });
    });
  } catch {
    // A metrics sink must never change the request's result.
  }
}
