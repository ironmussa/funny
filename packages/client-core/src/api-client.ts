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

/** A 401 that means the session expired (the session probe's only means "signed out"). */
function endsSession(method: string, pathname: string, status: number): boolean {
  return status === 401 && !(method === 'GET' && isSessionProbe(pathname));
}

/**
 * A server failure that counts toward opening the circuit: not a gateway's
 * (502 / 504, the runner behind the server) and not a git diff read's.
 */
function countsAsOutage(method: string, path: string, status: number): boolean {
  return status >= 500 && status !== 502 && status !== 504 && !isGitDiffReadRequest(method, path);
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
 * A tRPC procedure answers `{ error: { message, friendlyMessage?, reason?, data: { httpStatus } } }`
 * where a REST route answers `{ error: string, friendlyMessage?, code? }`; read both the same way.
 */
function flattenTrpcError(body: JsonObject): JsonObject {
  const error = body.error;
  if (!isJsonObject(error) || !isString(error.message)) return body;
  const { data } = error;
  if (!isJsonObject(data) || !isNumber(data.httpStatus)) return body;
  const flat: JsonObject = { error: error.message };
  if (isString(error.friendlyMessage)) flat.friendlyMessage = error.friendlyMessage;
  if (isString(error.reason)) flat.code = error.reason;
  return flat;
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

/**
 * An identical GET that starts within this long of another one shares its
 * answer instead of going out again. Different parts of the UI ask for the same
 * thing in the same tick: measured over a day, 15% of the requests repeated one
 * in flight, 94% of them within 50 ms. It is short on purpose: a caller that
 * asks later (after a realtime event, after a write) must get an answer read
 * after it asked.
 */
export const SHARED_GET_WINDOW_MS = 100;

/** A GET on the wire, and the callers waiting for it. */
interface Flight {
  startedAt: number;
  text: Promise<string>;
  /** Adds a caller: the request is cancelled only when every caller has given up. */
  join(cancellation: ClientCancellation | undefined): void;
}

function abortedError(): ApiClientError {
  return { type: 'INTERNAL', message: 'Request aborted' };
}

/** What makes two GETs the same request: the path with its query, and the caller's headers. */
function flightKey(path: string, headers: Readonly<Record<string, string>> | undefined): string {
  const entries = Object.entries(headers ?? {})
    .map(([name, value]) => `${name.toLowerCase()}:${value}`)
    .sort();
  return [path, ...entries].join('\n');
}

/**
 * The cancellation of a shared request: aborted once every caller has aborted.
 * A caller without a cancellation never gives up, so the request then runs to
 * its end.
 */
function createFlightCancellation() {
  const listeners = new Set<() => void>();
  const unsubscribes: (() => void)[] = [];
  let waiting = 0;
  let keep = false;
  let aborted = false;
  const settle = () => {
    if (aborted || keep || waiting > 0) return;
    aborted = true;
    for (const listener of listeners) listener();
  };
  const cancellation: ClientCancellation = {
    get aborted() {
      return aborted;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    cancellation,
    join(caller: ClientCancellation | undefined): void {
      if (!caller) {
        keep = true;
        return;
      }
      if (caller.aborted) return settle();
      waiting++;
      unsubscribes.push(
        caller.subscribe(() => {
          waiting--;
          settle();
        }),
      );
    },
    release(): void {
      for (const unsubscribe of unsubscribes) unsubscribe();
    },
  };
}

/** The shared answer, unless this caller aborts first. */
function untilAborted<T>(answer: Promise<T>, caller: ClientCancellation | undefined): Promise<T> {
  if (!caller) return answer;
  return new Promise<T>((resolve, reject) => {
    if (caller.aborted) return reject(abortedError());
    const unsubscribe = caller.subscribe(() => reject(abortedError()));
    answer.then(
      (value) => {
        unsubscribe();
        resolve(value);
      },
      (error) => {
        unsubscribe();
        reject(error);
      },
    );
  });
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

  /** Sends one request and resolves to the text of its successful answer. */
  const exchange = async (path: string, init: ApiRequestInit): Promise<string> => {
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

    /** The error of a request that got no answer: aborted by its callers, or a network failure. */
    const unanswered = (abortError: boolean, message: string): ApiClientError => {
      if (init.cancellation?.aborted || abortError) {
        // Client-initiated cancellations (e.g. superseded git polls) are not
        // transport failures; ending them as ERROR inflates failed-span counts.
        span.end('OK');
        return abortedError();
      }
      span.end('ERROR');
      recordFailure(startedAt);
      reportFailure('network', 0, message);
      dependencies.telemetry.metric('http.client.duration', dependencies.clock() - startedAt, {
        type: 'gauge',
        unit: 'ms',
        attributes: { method, path: normalizeRoute(path), status: '0' },
      });
      return {
        type: 'INTERNAL',
        message,
        friendlyMessage: dependencies.networkFriendlyMessage(),
      };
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
      throw unanswered(hasName(error) && error.name === 'AbortError', String(error));
    }

    dependencies.telemetry.metric('http.client.duration', dependencies.clock() - startedAt, {
      type: 'gauge',
      unit: 'ms',
      attributes: { method, path: normalizeRoute(path), status: String(response.status) },
    });
    if (!response.ok) {
      span.end('ERROR');
      const pathNoQuery = path.split('?')[0];
      if (endsSession(method, pathNoQuery, response.status)) {
        dependencies.onUnauthorized(pathNoQuery);
      }
      if (countsAsOutage(method, path, response.status)) recordFailure(startedAt);
      const responseText = await response.text().catch(() => '');
      const body = flattenTrpcError(parseBody(responseText));
      const message = httpErrorMessage(body, response.status);
      reportFailure('http', response.status, message);
      throw httpError(body, response.status, message);
    }

    span.end('OK');
    dependencies.circuitBreaker.recordSuccess();
    try {
      return await response.text();
    } catch (error) {
      throw asApiError(error);
    }
  };

  const flights = new Map<string, Flight>();

  /** Starts a GET that later identical callers may share. */
  const startFlight = (key: string, path: string, init: ApiRequestInit): Flight => {
    const shared = createFlightCancellation();
    // Before the request goes out, so a caller that already gave up sends an aborted one.
    shared.join(init.cancellation);
    const text = exchange(path, { headers: init.headers, cancellation: shared.cancellation });
    const flight: Flight = { startedAt: dependencies.clock(), text, join: shared.join };
    const forget = () => {
      if (flights.get(key) === flight) flights.delete(key);
    };
    // An aborted request is never joined.
    if (!shared.cancellation.aborted) {
      flights.set(key, flight);
      shared.cancellation.subscribe(forget);
    }
    const finish = () => {
      shared.release();
      forget();
    };
    text.then(finish, finish);
    return flight;
  };

  /** A GET's answer: the one of an identical GET that just started, else its own. */
  const sharedGet = (path: string, init: ApiRequestInit): Promise<string> => {
    const key = flightKey(path, init.headers);
    const current = flights.get(key);
    const joins =
      current !== undefined && dependencies.clock() - current.startedAt < SHARED_GET_WINDOW_MS;
    if (joins) {
      dependencies.telemetry.metric('http.client.shared', 1, {
        type: 'gauge',
        unit: '1',
        attributes: { method: 'GET', path: normalizeRoute(path) },
      });
    }
    if (!joins) return untilAborted(startFlight(key, path, init).text, init.cancellation);
    current.join(init.cancellation);
    return untilAborted(current.text, init.cancellation);
  };

  const send = (method: string, path: string, init: ApiRequestInit): Promise<string> => {
    if (method === 'GET') return sharedGet(path, init);
    // A read that starts after a write must not get an answer asked before it.
    flights.clear();
    return exchange(path, init);
  };

  return {
    async request<T>(path: string, init: ApiRequestInit = {}): Promise<T> {
      const method = init.method ?? 'GET';
      const responseText = await send(method, path, init);
      try {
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
