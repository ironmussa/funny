import { observeSlowSyncCalls, type RecordSlowSyncCall } from '@funny/shared/lib/slow-sync-call';

interface SlowCallPoint {
  name: string;
  value: number;
  opts: Parameters<RecordSlowSyncCall>[2];
}

/** Keeps the points of slow calls, measured with the caller's clock, until `stop`. */
export function recordSlowCalls(now: () => number) {
  const points: SlowCallPoint[] = [];
  const stop = observeSlowSyncCalls((name, value, opts) => points.push({ name, value, opts }), now);
  return {
    points,
    operations: () => points.map((point) => point.opts.attributes.operation),
    stop,
  };
}
