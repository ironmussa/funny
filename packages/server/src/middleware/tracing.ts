/**
 * One span per API request. It continues the browser's trace (`traceparent`)
 * and runs the handlers inside it: their logs and spans join the trace, and
 * `GrpcRunnerRequestAdapter` passes it on to the runner.
 */

import { parseTraceparent, runWithTrace } from '@funny/shared/lib/trace-context';
import type { Context, Next } from 'hono';
import { matchedRoutes } from 'hono/route';

import { startSpan } from '../lib/telemetry.js';

const TRPC = '/api/trpc/';

/**
 * The span's route: the matched pattern, never the raw path, which would make
 * one name per id. A tRPC path is its procedure names, already few.
 */
function routeOf(c: Context): string {
  if (c.req.path.startsWith(TRPC)) return c.req.path;
  const handler = [...matchedRoutes(c)].reverse().find((route) => !route.path.endsWith('/*'));
  // Only the catch-all matched: the runner serves it, and its span has the route.
  return handler?.path ?? 'runner proxy';
}

export async function tracingMiddleware(c: Context, next: Next): Promise<void> {
  const incoming = parseTraceparent(c.req.header('traceparent'));
  const span = startSpan(c.req.method, {
    traceId: incoming?.traceId,
    parentSpanId: incoming?.spanId,
    attributes: { 'http.method': c.req.method, 'http.url': c.req.path },
  });

  await runWithTrace(span, next);

  const { status } = c.res;
  span.name = `${c.req.method} ${routeOf(c)}`;
  span.attributes['http.status_code'] = status;
  span.end(status >= 500 ? 'error' : 'ok', status >= 500 ? `HTTP ${status}` : undefined);
}
