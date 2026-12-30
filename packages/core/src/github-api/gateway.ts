/**
 * The one way a funny process talks to GitHub's API (REST and GraphQL).
 *
 * Every call, whoever makes it (the runner's GitHub routes, the issue
 * factory, the GitHub App's token issuer), goes through `request`, so the
 * rules below hold for all of them at once instead of once per caller:
 *
 * - **One request per thing asked.** Concurrent GETs of the same path with the
 *   same credential share one request to GitHub.
 * - **Answers are kept** (`response-cache.ts`): served again without asking
 *   while fresh, then confirmed with `If-None-Match` (a 304 is free against
 *   the rate limit). A caller's {@link ReadPolicy} says how fresh is fresh,
 *   whether a "not found" is kept, and whether the last answer may stand in
 *   when GitHub cannot be asked.
 * - **A rate limit stops the credential, not just the caller**
 *   (`rate-limit-gate.ts`): once GitHub says to back off, no read with that
 *   credential reaches it until the time it named, and then one probes first.
 *   Writes are never refused here: GitHub answers them itself.
 * - **Every call ends**: a timeout aborts the request. A read that GitHub does
 *   not start to answer is asked once more within that time, on a new
 *   connection; a write never is, since GitHub may have done it.
 * - **Every call is reported** to the listeners (`subscribe`), with how it was
 *   answered, so a process measures its GitHub traffic in one place.
 *
 * An HTTP answer, whatever its status, is `ok(Response)`; `err` means GitHub
 * gave no answer (network, timeout, the caller's signal).
 */

import { retryAsync, runAsync } from '@funny/shared/async';
import { err, ok, ResultAsync, type Result } from 'neverthrow';

import {
  admit,
  cooldownUntil,
  isRateLimitRefusal,
  OPEN_GATE,
  settle,
  type GateOutcome,
  type GateState,
} from './rate-limit-gate.js';
import {
  createResponseCache,
  credentialFingerprint,
  responseKey,
  type CachedAnswer,
  type ResponseCache,
} from './response-cache.js';

/** How a GET uses the answers kept from earlier reads. */
export interface ReadPolicy {
  /** An answer younger than this is served without asking GitHub. */
  freshMs: number;
  /** A "not found" (404, 410, 422) is served again for this long; 0 keeps none. */
  negativeMs: number;
  /**
   * Serve the last answer when GitHub cannot be asked (unreachable, or the
   * credential is rate limited). False for a caller that acts on what it reads.
   */
  serveStale: boolean;
}

/** Ask GitHub every time; only a 304 is answered from the kept answer. */
const ALWAYS_REVALIDATE: ReadPolicy = { freshMs: 0, negativeMs: 0, serveStale: false };

/**
 * For a read of what cannot change (a file at a full commit SHA, a check that
 * ended): what GitHub answered once is the answer for good. A "not found" is still asked again (it may be access
 * that was missing, not the file).
 */
export const IMMUTABLE_READ: ReadPolicy = {
  freshMs: Number.POSITIVE_INFINITY,
  negativeMs: 0,
  serveStale: false,
};

export interface GithubCall {
  /** `GET` by default. */
  method?: string;
  /** From the API root: `/repos/o/r/pulls`, `/graphql`. */
  path: string;
  /** The full `Authorization` value (`Bearer …`, `token …`); `null` asks anonymously. */
  authorization: string | null;
  /** Extra headers; `Accept` defaults to GitHub's JSON. */
  headers?: Record<string, string>;
  body?: string;
  /** For a GET; {@link ALWAYS_REVALIDATE} by default. */
  read?: ReadPolicy;
  /**
   * A call that is not a GET but only reads (a GraphQL query): it waits out
   * the credential's rate limit like a GET. Nothing of its answer is kept.
   */
  reads?: boolean;
  /** Stops the caller's wait. A GET shared with other callers keeps running for them. */
  signal?: AbortSignal;
  timeoutMs?: number;
  redirect?: RequestRedirect;
}

export interface GithubTransportError {
  kind: 'network' | 'timeout' | 'aborted';
  message: string;
}

/** How a call was answered. */
export type GithubCallOutcome =
  /** From a kept answer, without asking GitHub. */
  | 'fresh'
  /** A kept "not found", without asking GitHub. */
  | 'negative'
  /** GitHub confirmed the kept answer (304). */
  | 'revalidated'
  /** GitHub answered. */
  | 'network'
  /** Another caller's request for the same thing. */
  | 'shared'
  /** The kept answer, because GitHub could not be asked. */
  | 'stale'
  /** Refused here: the credential is rate limited and nothing was kept. */
  | 'refused'
  /** GitHub refused for its rate limit. */
  | 'limited'
  /** No answer. */
  | 'error';

export interface GithubCallEvent {
  method: string;
  /** The path without its values (`/repos/:owner/:repo/pulls/:n`). */
  route: string;
  /** The status the caller got; `null` without an answer. */
  status: number | null;
  outcome: GithubCallOutcome;
  durationMs: number;
  /** `x-ratelimit-remaining` of GitHub's answer, when this call got one. */
  rateLimitRemaining: number | null;
  /** How long the credential must wait, when the call found or started a cooldown. */
  cooldownMs: number | null;
}

export interface GithubGatewayOptions {
  fetch?: typeof fetch;
  /** API root, `https://api.github.com` by default. */
  api?: string;
  userAgent?: string;
  cache?: ResponseCache;
  now?: () => number;
  /** Default timeout of a call, a read's second try included. */
  timeoutMs?: number;
  /** How long a read waits for GitHub to start answering before it is asked again. */
  answerTimeoutMs?: number;
}

export interface GithubGateway {
  request(call: GithubCall): ResultAsync<Response, GithubTransportError>;
  /** Called after every call; answers the function that stops it. */
  subscribe(listener: (event: GithubCallEvent) => void): () => void;
  /** Forget every kept answer and cooldown (tests). */
  reset(): void;
  /** Incremented on every `reset()`, so companion caches stay in sync in tests. */
  resetEpoch(): number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
/**
 * GitHub itself ends an API request after 10 seconds, so a read without even
 * the answer's headers by then is on a connection that hangs. Two tries end
 * before the 30 s the server waits for a runner, so the user sees this error.
 */
const DEFAULT_ANSWER_TIMEOUT_MS = 10_000;
/** Statuses that say "there is no such thing" rather than "GitHub failed". */
const NOT_FOUND_STATUSES = new Set([404, 410, 422]);
/** Statuses whose `Response` must have no body. */
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);
/** Headers that describe the bytes on the wire, not the decoded body kept here. */
const WIRE_HEADERS = ['content-encoding', 'content-length', 'transfer-encoding'];
/** Gates kept before the settled cooldowns are swept. */
const GATES_SWEEP_AT = 1_000;

/** An answer read to the end, so it can be kept and given to several callers. */
interface Snapshot {
  status: number;
  headers: Headers;
  body: ArrayBuffer;
}

interface Served {
  snapshot: Snapshot;
  outcome: GithubCallOutcome;
  rateLimitRemaining: number | null;
  cooldownMs: number | null;
}

/** What a call that ran out of time rejects with. */
const TIMED_OUT = { reason: 'timeout' } as const;
/** What a try of a read rejects with when GitHub did not start to answer. */
const NO_ANSWER = { reason: 'no answer' } as const;

const isPositive = (answer: CachedAnswer) => answer.status >= 200 && answer.status < 300;

/** GitHub's rate limits are per resource: one used up does not stop the others. */
function resourceOf(path: string): string {
  if (path.startsWith('/graphql')) return 'graphql';
  if (path.startsWith('/search/')) return 'search';
  return 'core';
}

/** Path segments after which the rest is a name (a file path, a branch), not a route. */
const NAME_TAILS = new Set(['contents', 'branches', 'compare', 'ref', 'refs', 'labels']);
/** Roots whose next segments are names: `/repos/:owner/:repo`, `/users/:name`. */
const NAMED_ROOTS = new Map<string, readonly string[]>([
  ['repos', [':owner', ':repo']],
  ['users', [':name']],
  ['orgs', [':name']],
]);

/** One segment of a path without its value. */
function routeSegment(segment: string): string {
  if (/^\d+$/.test(segment)) return ':n';
  return /^[0-9a-f]{7,40}$/i.test(segment) ? ':sha' : segment;
}

/** A path without its values, to group calls: `/repos/:owner/:repo/pulls/:n`. */
export function githubRoute(path: string): string {
  const segments = (path.split('?')[0] ?? '').split('/').filter(Boolean);
  const names = NAMED_ROOTS.get(segments[0] ?? '') ?? [];
  const route: string[] = [];
  for (const [index, segment] of segments.entries()) {
    if (NAME_TAILS.has(segments[index - 1] ?? '')) {
      route.push('*');
      break;
    }
    route.push(index === 0 ? segment : (names[index - 1] ?? routeSegment(segment)));
  }
  return `/${route.join('/')}`;
}

function remainingOf(headers: Headers): number | null {
  const value = headers.get('x-ratelimit-remaining');
  return value !== null && /^\d+$/.test(value) ? Number(value) : null;
}

function toResponse(snapshot: Snapshot, outcome: GithubCallOutcome): Response {
  const headers = new Headers(snapshot.headers);
  for (const name of WIRE_HEADERS) headers.delete(name);
  // `hit` for an answer served without asking, as callers already read it.
  headers.set('x-funny-cache', outcome === 'fresh' || outcome === 'negative' ? 'hit' : outcome);
  const empty = NULL_BODY_STATUSES.has(snapshot.status) || snapshot.body.byteLength === 0;
  return new Response(empty ? null : snapshot.body, { status: snapshot.status, headers });
}

function fromAnswer(answer: CachedAnswer): Snapshot {
  const headers = new Headers();
  if (answer.contentType) headers.set('content-type', answer.contentType);
  if (answer.etag) headers.set('etag', answer.etag);
  if (answer.link) headers.set('link', answer.link);
  return { status: answer.status, headers, body: answer.body };
}

function bytesOf(text: string): ArrayBuffer {
  const encoded = new TextEncoder().encode(text);
  const buffer = new ArrayBuffer(encoded.byteLength);
  new Uint8Array(buffer).set(encoded);
  return buffer;
}

/** The answer given in GitHub's place while a credential waits out its rate limit. */
function refusal(retryAfterMs: number): Snapshot {
  const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  return {
    status: 429,
    headers: new Headers({ 'content-type': 'application/json', 'retry-after': String(seconds) }),
    body: bytesOf(
      JSON.stringify({ message: 'GitHub rate limit: backing off', retryAfter: seconds }),
    ),
  };
}

const aborted = (): GithubTransportError => ({
  kind: 'aborted',
  message: 'The GitHub request was cancelled',
});

/** `pending`, or `aborted` as soon as the caller's signal fires. */
function untilAborted<T>(
  pending: Promise<Result<T, GithubTransportError>>,
  signal: AbortSignal | undefined,
): Promise<Result<T, GithubTransportError>> {
  if (!signal) return pending;
  if (signal.aborted) return Promise.resolve(err(aborted()));
  return new Promise((resolve) => {
    const onAbort = () => resolve(err(aborted()));
    signal.addEventListener('abort', onAbort, { once: true });
    void pending.then((result) => {
      signal.removeEventListener('abort', onAbort);
      resolve(result);
    });
  });
}

/** The headers of a request: GitHub's own, the call's, then `extra` (the conditional ones). */
function headersOf(
  call: GithubCall,
  extra: Record<string, string>,
  userAgent: string,
): Record<string, string> {
  const headers = new Headers(call.headers);
  if (!headers.has('accept')) headers.set('accept', 'application/vnd.github+json');
  if (!headers.has('user-agent')) headers.set('user-agent', userAgent);
  headers.set('x-github-api-version', '2022-11-28');
  if (call.authorization) headers.set('authorization', call.authorization);
  if (call.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  for (const [name, value] of Object.entries(extra)) headers.set(name, value);
  return Object.fromEntries(headers);
}

/**
 * `fetchOnce` for a read: GitHub's answer up to its headers, asked once more
 * when it does not start within `answerTimeoutMs`.
 */
function fetchRead(
  fetchOnce: (signal: AbortSignal) => Promise<Response>,
  answerTimeoutMs: number,
  signal: AbortSignal,
): Promise<Response> {
  return retryAsync(
    (trySignal) =>
      runAsync(
        // `signal` too: it still ends the body's download once the try is over.
        (answerSignal) => fetchOnce(AbortSignal.any([answerSignal, signal])),
        { signal: trySignal, timeoutMs: answerTimeoutMs, timeoutError: () => NO_ANSWER },
      ),
    { signal, times: 1, delayMs: () => 0, while: (cause) => cause === NO_ANSWER },
  );
}

export function createGithubGateway(options: GithubGatewayOptions = {}): GithubGateway {
  // Read at call time: a test may replace the global `fetch` or the clock later.
  const doFetch: (input: string, init: RequestInit) => Promise<Response> =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const now = options.now ?? (() => Date.now());
  const api = options.api ?? 'https://api.github.com';
  const userAgent = options.userAgent ?? 'funny';
  const defaultTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const answerTimeoutMs = options.answerTimeoutMs ?? DEFAULT_ANSWER_TIMEOUT_MS;
  const cache = options.cache ?? createResponseCache();
  /** Only credentials that are not `open`. */
  const gates = new Map<string, GateState>();
  const inflight = new Map<string, Promise<Result<Served, GithubTransportError>>>();
  const listeners = new Set<(event: GithubCallEvent) => void>();
  let resetCount = 0;

  function setGate(key: string, state: GateState): void {
    if (state.kind === 'open') {
      gates.delete(key);
      return;
    }
    gates.set(key, state);
    if (gates.size <= GATES_SWEEP_AT) return;
    const at = now();
    for (const [other, gate] of gates) {
      if (gate.kind === 'cooling' && gate.until <= at) gates.delete(other);
    }
  }

  function settleGate(key: string, outcome: GateOutcome, probe: boolean): void {
    setGate(key, settle(gates.get(key) ?? OPEN_GATE, outcome, probe, now()));
  }

  /** One call to GitHub, read to the end within the timeout. */
  async function send(
    call: GithubCall,
    extra: Record<string, string>,
    signal: AbortSignal | undefined,
  ): Promise<Result<Snapshot, GithubTransportError>> {
    const method = (call.method ?? 'GET').toUpperCase();
    try {
      const snapshot = await runAsync(
        async (requestSignal): Promise<Snapshot> => {
          const fetchOnce = (attempt: AbortSignal) =>
            doFetch(`${api}${call.path}`, {
              method,
              headers: headersOf(call, extra, userAgent),
              body: call.body,
              redirect: call.redirect,
              signal: attempt,
            });
          const res = await (method === 'GET' || call.reads
            ? fetchRead(fetchOnce, answerTimeoutMs, requestSignal)
            : fetchOnce(requestSignal));
          return {
            status: res.status,
            headers: res.headers,
            body: await res.arrayBuffer(),
          };
        },
        {
          signal,
          timeoutMs: call.timeoutMs ?? defaultTimeoutMs,
          timeoutError: () => TIMED_OUT,
        },
      );
      return ok(snapshot);
    } catch (cause) {
      if (cause === TIMED_OUT || cause === NO_ANSWER) {
        return err({ kind: 'timeout', message: `GitHub did not answer ${method} ${call.path}` });
      }
      if (signal?.aborted) return err(aborted());
      return err({ kind: 'network', message: `GitHub unreachable: ${String(cause)}` });
    }
  }

  /** Whether `snapshot` is GitHub's rate limit; when it is, the credential starts waiting. */
  function noteRateLimit(gateKey: string, snapshot: Snapshot, probe: boolean): number | null {
    const { status, headers, body } = snapshot;
    const text = status === 403 ? new TextDecoder().decode(body) : '';
    if (!isRateLimitRefusal(status, headers, text)) {
      settleGate(gateKey, { kind: 'answered' }, probe);
      return null;
    }
    const until = cooldownUntil(headers, now());
    settleGate(gateKey, { kind: 'limited', until }, probe);
    return until - now();
  }

  /**
   * Ask the credential's gate for a read: how long to wait when it is refused,
   * else whether the read goes out as the credential's probe.
   */
  function admitRead(gateKey: string): { wait: number } | { probe: boolean } {
    const { state, admission } = admit(gates.get(gateKey) ?? OPEN_GATE, now());
    setGate(gateKey, state);
    if (admission.kind === 'refuse') return { wait: admission.retryAfterMs };
    return { probe: admission.kind === 'probe' };
  }

  /**
   * A call that is not a GET. A write is sent as is, never refused here; one
   * that only reads (`reads`) waits out the credential's rate limit.
   */
  async function passThrough(
    call: GithubCall,
    gateKey: string,
  ): Promise<Result<Served, GithubTransportError>> {
    const admitted = call.reads ? admitRead(gateKey) : { probe: false };
    if ('wait' in admitted) return served(refusal(admitted.wait), 'refused', admitted.wait);
    const sent = await send(call, {}, call.signal);
    if (sent.isErr()) {
      settleGate(gateKey, { kind: 'failed' }, admitted.probe);
      return err(sent.error);
    }
    const cooldownMs = noteRateLimit(gateKey, sent.value, admitted.probe);
    return served(sent.value, cooldownMs === null ? 'network' : 'limited', cooldownMs);
  }

  const served = (
    snapshot: Snapshot,
    outcome: GithubCallOutcome,
    cooldownMs: number | null = null,
  ): Result<Served, GithubTransportError> =>
    ok({ snapshot, outcome, rateLimitRemaining: remainingOf(snapshot.headers), cooldownMs });

  /** The kept answer in GitHub's place when the policy allows one, else `otherwise`. */
  const standIn = (
    stale: Snapshot | undefined,
    cooldownMs: number | null,
    otherwise: Result<Served, GithubTransportError>,
  ) => (stale ? served(stale, 'stale', cooldownMs) : otherwise);

  /** GitHub confirmed what was kept (304): it is current as of now. */
  function confirm(key: string, kept: CachedAnswer, confirmedBy: Snapshot) {
    cache.set(key, { ...kept, confirmedAt: now() });
    const confirmed = fromAnswer(kept);
    const remaining = confirmedBy.headers.get('x-ratelimit-remaining');
    if (remaining !== null) confirmed.headers.set('x-ratelimit-remaining', remaining);
    return served(confirmed, 'revalidated');
  }

  /** Keep GitHub's answer for the next read, as far as the policy has a use for it. */
  function keep(key: string, snapshot: Snapshot, policy: ReadPolicy): void {
    const answer: CachedAnswer = {
      status: snapshot.status,
      body: snapshot.body,
      contentType: snapshot.headers.get('content-type'),
      etag: snapshot.headers.get('etag'),
      link: snapshot.headers.get('link'),
      confirmedAt: now(),
    };
    if (isPositive(answer)) {
      // An answer nothing could serve again (no ETag, no fresh window) is not kept.
      if (answer.etag || policy.freshMs > 0 || policy.serveStale) cache.set(key, answer);
      return;
    }
    if (!NOT_FOUND_STATUSES.has(answer.status)) return;
    // What was kept is gone; the "not found" takes its place when the policy keeps one.
    if (policy.negativeMs > 0) cache.set(key, { ...answer, etag: null });
    else cache.delete(key);
  }

  /** What a read gets from GitHub's answer, which is kept or confirms what was. */
  function answered(
    read: { key: string; gateKey: string; policy: ReadPolicy; kept: CachedAnswer | undefined },
    snapshot: Snapshot,
    probe: boolean,
    stale: Snapshot | undefined,
  ): Result<Served, GithubTransportError> {
    if (snapshot.status === 304 && read.kept) {
      settleGate(read.gateKey, { kind: 'answered' }, probe);
      return confirm(read.key, read.kept, snapshot);
    }
    const cooldownMs = noteRateLimit(read.gateKey, snapshot, probe);
    if (cooldownMs === null) {
      keep(read.key, snapshot, read.policy);
      return served(snapshot, 'network');
    }
    return standIn(stale, cooldownMs, served(snapshot, 'limited', cooldownMs));
  }

  /** A GET that was not answered from a fresh kept answer. */
  async function read(
    call: GithubCall,
    key: string,
    gateKey: string,
    policy: ReadPolicy,
    kept: CachedAnswer | undefined,
  ): Promise<Result<Served, GithubTransportError>> {
    /** What stands in when GitHub cannot be asked, when the policy allows it. */
    const stale = policy.serveStale && kept ? fromAnswer(kept) : undefined;

    const admitted = admitRead(gateKey);
    if ('wait' in admitted) {
      return standIn(
        stale,
        admitted.wait,
        served(refusal(admitted.wait), 'refused', admitted.wait),
      );
    }
    const { probe } = admitted;

    const sent = await send(call, kept?.etag ? { 'if-none-match': kept.etag } : {}, undefined);
    if (sent.isOk()) return answered({ key, gateKey, policy, kept }, sent.value, probe, stale);
    settleGate(gateKey, { kind: 'failed' }, probe);
    return standIn(stale, null, err(sent.error));
  }

  /** The kept answer, when the policy still serves it without asking GitHub. */
  function freshAnswer(kept: CachedAnswer | undefined, policy: ReadPolicy): Served | undefined {
    if (!kept) return undefined;
    const positive = isPositive(kept);
    if (now() - kept.confirmedAt >= (positive ? policy.freshMs : policy.negativeMs)) {
      return undefined;
    }
    return {
      snapshot: fromAnswer(kept),
      outcome: positive ? 'fresh' : 'negative',
      rateLimitRemaining: null,
      cooldownMs: null,
    };
  }

  async function get(call: GithubCall): Promise<Result<Served, GithubTransportError>> {
    const policy = call.read ?? ALWAYS_REVALIDATE;
    const fingerprint = credentialFingerprint(call.authorization);
    const accept = new Headers(call.headers).get('accept') ?? '';
    const key = responseKey(fingerprint, accept.toLowerCase(), call.path);

    const kept = cache.get(key);
    const fresh = freshAnswer(kept, policy);
    if (fresh) return ok(fresh);

    const running = inflight.get(key);
    if (running) {
      const shared = await untilAborted(running, call.signal);
      return shared.map((value) => ({ ...value, outcome: 'shared' as const }));
    }
    // A kept "not found" past its time is as good as nothing kept.
    const usable = kept && isPositive(kept) ? kept : undefined;
    const pending = read(call, key, `${fingerprint} ${resourceOf(call.path)}`, policy, usable);
    inflight.set(key, pending);
    void pending.then(() => {
      if (inflight.get(key) === pending) inflight.delete(key);
    });
    return untilAborted(pending, call.signal);
  }

  async function run(call: GithubCall): Promise<Result<Response, GithubTransportError>> {
    const method = (call.method ?? 'GET').toUpperCase();
    const startedAt = now();
    const result =
      method === 'GET'
        ? await get(call)
        : await passThrough(
            call,
            `${credentialFingerprint(call.authorization)} ${resourceOf(call.path)}`,
          );
    if (listeners.size > 0) {
      const event: GithubCallEvent = {
        method,
        route: githubRoute(call.path),
        status: result.isOk() ? result.value.snapshot.status : null,
        outcome: result.isOk() ? result.value.outcome : 'error',
        durationMs: now() - startedAt,
        rateLimitRemaining: result.isOk() ? result.value.rateLimitRemaining : null,
        cooldownMs: result.isOk() ? result.value.cooldownMs : null,
      };
      for (const listener of listeners) listener(event);
    }
    return result.map((value) => toResponse(value.snapshot, value.outcome));
  }

  return {
    request: (call) => new ResultAsync(run(call)),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    reset() {
      resetCount += 1;
      cache.clear();
      gates.clear();
      inflight.clear();
    },
    resetEpoch() {
      return resetCount;
    },
  };
}

/**
 * The process's gateway: every caller that does not inject its own `fetch`
 * (tests do) shares its kept answers and its cooldowns.
 */
export const githubGateway: GithubGateway = createGithubGateway();
