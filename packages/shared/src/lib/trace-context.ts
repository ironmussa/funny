/**
 * The operation the current code runs in, across awaits, so logs, spans and
 * calls to other processes join its trace without passing ids by hand
 * (W3C Trace Context). Server and runner only: it needs AsyncLocalStorage.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

export interface TraceContext {
  traceId: string;
  spanId: string;
}

/** Work started just before a request ended still belongs to it for this long. */
const LINGER_MS = 30_000;

interface Scope {
  context: TraceContext;
  /** When the operation ended, or null while it runs. */
  endedAt: number | null;
}

const scopes = new AsyncLocalStorage<Scope>();

/**
 * Run `work` inside an operation. A timer or connection created by `work`
 * outlives it and would carry its trace for ever, so the scope closes shortly
 * after `work` ends.
 */
export async function runWithTrace<T>(
  { traceId, spanId }: TraceContext,
  work: () => Promise<T>,
): Promise<T> {
  const scope: Scope = { context: { traceId, spanId }, endedAt: null };
  try {
    return await scopes.run(scope, work);
  } finally {
    scope.endedAt = Date.now();
  }
}

export function activeTrace(): TraceContext | undefined {
  const scope = scopes.getStore();
  if (!scope) return undefined;
  if (scope.endedAt !== null && Date.now() - scope.endedAt > LINGER_MS) return undefined;
  return scope.context;
}

// version-traceId-parentId-flags (https://www.w3.org/TR/trace-context/)
const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/;

/** Null for a missing or malformed header, and for the all-zero "no trace". */
export function parseTraceparent(header: string | null | undefined): TraceContext | null {
  const match = TRACEPARENT.exec(header ?? '');
  if (!match || /^0+$/.test(match[1])) return null;
  return { traceId: match[1], spanId: match[2] };
}

export function toTraceparent({ traceId, spanId }: TraceContext): string {
  return `00-${traceId}-${spanId}-01`;
}
