import { metric } from '@/lib/telemetry';

/** The step of landing a fetched thread in the store. */
type ThreadApplyPhase = 'hydrate' | 'adopt' | 'publish';

/**
 * Runs one synchronous step of landing a fetched thread and publishes its time
 * as `thread.load.apply_ms`. A thread's response is handled on the main thread
 * right after it is read (`http.client.handling_ms` named `threads.get`, up to
 * 1.6 s for a grid of threads); this says which step the time is in. `publish`
 * covers the store write and its synchronous subscribers, not React's render,
 * which `ui.react_commit` measures.
 */
export function timeThreadApply<T>(
  phase: ThreadApplyPhase,
  path: 'select' | 'live',
  messages: number,
  work: () => T,
): T {
  const startedAt = performance.now();
  try {
    return work();
  } finally {
    metric('thread.load.apply_ms', performance.now() - startedAt, {
      unit: 'ms',
      type: 'gauge',
      // oxlint-disable-next-line abbacchio/no-unbounded-metric-attribute -- a load path, not a URL
      attributes: { phase, path, messages: String(messages) },
    });
  }
}
