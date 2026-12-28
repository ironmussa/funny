/**
 * Names the synchronous calls that block the event loop.
 *
 * `process.event_loop.lag` says when a process stopped answering, not why. A
 * synchronous call of 100 ms or more records one `process.event_loop.sync_call`
 * point with its duration and name, so the two can be compared in time. A
 * faster call costs two reads of the clock and nothing else.
 *
 * A measured call can run inside another one (a commit inside its transaction):
 * each records its own point, so do not add their durations up.
 */

const SLOW_CALL_MS = 100;

/** Records a gauge; the `metric()` helper of each process fits. */
export type RecordSlowSyncCall = (
  name: string,
  value: number,
  opts: { unit: string; type: 'gauge'; attributes: { operation: string } },
) => void;

interface Observer {
  record: RecordSlowSyncCall;
  now: () => number;
}

let observer: Observer | null = null;

/** Sends this process's slow calls to `record`, until the returned function is called. */
export function observeSlowSyncCalls(
  record: RecordSlowSyncCall,
  now: () => number = () => performance.now(),
): () => void {
  const own: Observer = { record, now };
  observer = own;
  return () => {
    if (observer === own) observer = null;
  };
}

/** The moment a synchronous call starts, for `endSyncCall`. */
export function startSyncCall(): number {
  return observer ? observer.now() : Number.NaN;
}

/**
 * Reports the call started at `startedAt` when it was slow. `nameOf` gives a
 * stable name with few different values, never data (no parameter values,
 * content or paths); it runs only for a slow call.
 */
export function endSyncCall(startedAt: number, nameOf: () => string): void {
  if (!observer) return;
  const took = observer.now() - startedAt;
  // False too for a call that started before anything was observed (NaN).
  if (!(took >= SLOW_CALL_MS)) return;
  try {
    observer.record('process.event_loop.sync_call', Math.round(took), {
      type: 'gauge',
      unit: 'ms',
      attributes: { operation: nameOf() },
    });
  } catch {
    // Telemetry that fails must not change the outcome of the call it measures.
  }
}

/** Runs `call`, returns its result or rethrows its error, and reports it when it was slow. */
export function timeSyncCall<T>(name: string, call: () => T): T {
  const startedAt = startSyncCall();
  try {
    return call();
  } finally {
    endSyncCall(startedAt, () => name);
  }
}
