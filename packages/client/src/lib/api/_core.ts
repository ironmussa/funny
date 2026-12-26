import {
  createApiClient,
  createEndpointPolicy,
  validateRemoteOrigin,
  type ClientCancellation,
} from '@funny/client-core';
import type { DomainError } from '@funny/shared/errors';
import { THREAD_CONTEXT_HEADER } from '@funny/shared/thread-context';
import { ResultAsync } from 'neverthrow';

import i18n from '@/i18n/config';
import { emitUnauthorized } from '@/lib/api/auth-events';
import { createVisibleNextTask } from '@/lib/api/visible-next-task';
import { createClientLogger } from '@/lib/client-logger';
import { metric, startSpan } from '@/lib/telemetry';
import { clientComposition } from '@/platform/client-composition';
import { useCircuitBreakerStore } from '@/stores/circuit-breaker-store';

// ─── Git pull strategy (matches `PullStrategy` in @funny/core/git/remote.ts) ──
export type PullStrategy = 'ff-only' | 'merge' | 'rebase';

const endpointPolicy = createEndpointPolicy(clientComposition.platform.transport.environment);
const log = createClientLogger('api');

export function validateContainerUrl(raw: string): string | null {
  return validateRemoteOrigin(raw, endpointPolicy.remoteOriginAllowlist);
}

const apiClient = createApiClient({
  transport: clientComposition.platform.transport,
  endpointPolicy,
  clock: () => performance.now(),
  telemetry: {
    startSpan,
    metric,
    reportFailure: (failure) => {
      log.error('API request failed', { ...failure, online: navigator.onLine });
    },
  },
  circuitBreaker: {
    snapshot: () => useCircuitBreakerStore.getState(),
    recordFailure: () => useCircuitBreakerStore.getState().recordFailure(),
    recordSuccess: () => useCircuitBreakerStore.getState().recordSuccess(),
  },
  onUnauthorized: emitUnauthorized,
  // Measured only while the page stays visible: a hidden tab throttles timers.
  nextTask: createVisibleNextTask(document, (fn) => setTimeout(fn, 0)),
  networkFriendlyMessage: () =>
    i18n.t('errors.networkError', {
      defaultValue: 'Unable to reach the server. Check your connection and try again.',
    }),
});

function cancellationFromSignal(
  signal: AbortSignal | null | undefined,
): ClientCancellation | undefined {
  if (!signal) return undefined;
  return {
    get aborted() {
      return signal.aborted;
    },
    subscribe(listener) {
      signal.addEventListener('abort', listener, { once: true });
      return () => signal.removeEventListener('abort', listener);
    },
  };
}

function headersFromInit(headers: HeadersInit | undefined): Record<string, string> | undefined {
  if (!headers) return undefined;
  const result: Record<string, string> = {};
  new Headers(headers).forEach((value, key) => {
    result[key] = value;
  });
  return result;
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

export function request<T>(path: string, init?: RequestInit): ResultAsync<T, DomainError> {
  const promise = apiClient.request<T>(path, {
    method: init?.method,
    headers: headersFromInit(init?.headers),
    body: isString(init?.body) ? init.body : undefined,
    cancellation: cancellationFromSignal(init?.signal),
  });
  // SAFETY: apiClient.request only rejects with ApiClientError objects (every
  // throw in client-core's api-client.ts builds one), which have DomainError's shape.
  return ResultAsync.fromPromise(promise, (error) => error as DomainError);
}

// ─── Thread context ──────────────────────────────────────────────────────────
// The thread whose view is open. Requests about that thread's workspace (files,
// search, skills) carry it so the server runs them where the thread runs — its
// own sandbox, or the machine holding its checkout. Registered by
// `lib/thread-context-source.ts`; null outside a thread.
let threadContextSource: () => string | null = () => null;

export function setThreadContextSource(source: () => string | null): void {
  threadContextSource = source;
}

/** Headers naming the open thread, for a `fetch` made outside `request`. */
export function threadContextHeaders(): Record<string, string> {
  const threadId = threadContextSource();
  return threadId ? { [THREAD_CONTEXT_HEADER]: threadId } : {};
}

/** `request` that runs where this thread runs (see `THREAD_CONTEXT_HEADER`); null: no thread. */
export function requestForThread<T>(
  threadId: string | null | undefined,
  path: string,
  init?: RequestInit,
): ResultAsync<T, DomainError> {
  if (!threadId) return request<T>(path, init);
  const headers = new Headers(init?.headers);
  headers.set(THREAD_CONTEXT_HEADER, threadId);
  return request<T>(path, { ...init, headers });
}

/** `request` for the open thread's workspace. */
export function requestInThread<T>(path: string, init?: RequestInit): ResultAsync<T, DomainError> {
  return requestForThread<T>(threadContextSource(), path, init);
}

/**
 * A URL the browser loads by itself (`<img src>`, iframes), which cannot carry
 * the header: the open thread goes in `?threadId=` instead.
 */
export function urlInThread(url: string): string {
  const threadId = threadContextSource();
  if (!threadId) return url;
  return `${url}${url.includes('?') ? '&' : '?'}threadId=${encodeURIComponent(threadId)}`;
}
