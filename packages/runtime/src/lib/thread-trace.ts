/**
 * @domain subdomain: Shared Kernel
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * The trace of each thread's running agent, so spans and logs created across
 * modules (agent runner, git handlers) join it. An agent outlives the request
 * that started it, so the request's own trace does not cover it.
 */

import type { TraceContext } from '@funny/shared/lib/trace-context';

const threadTraceMap = new Map<string, TraceContext>();

/** Set the active trace context for a thread */
export function setThreadTrace(threadId: string, ctx: TraceContext): void {
  threadTraceMap.set(threadId, ctx);
}

/** Get the active trace context for a thread (if any) */
export function getThreadTrace(threadId: string): TraceContext | undefined {
  return threadTraceMap.get(threadId);
}

/** Clear the trace context for a thread */
export function clearThreadTrace(threadId: string): void {
  threadTraceMap.delete(threadId);
}
