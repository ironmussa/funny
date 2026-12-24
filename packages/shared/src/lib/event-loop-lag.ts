/**
 * Reports each time the process stopped answering: while the event loop is
 * blocked every request waits, and each one looks slow for no reason of its own.
 *
 * A timer that should fire every `SAMPLE_MS` fires late by as long as the loop
 * was blocked. The metric's name (`process.event_loop.lag`) is one Abbacchio
 * reads pauses from, so `find-problems` names the operation around each one.
 */

const SAMPLE_MS = 100;
/** A shorter delay is not reported. */
const MIN_LAG_MS = 100;
/** A longer one is a suspended computer, not a blocked loop. */
const MAX_LAG_MS = 30_000;

/** Records a gauge; the `metric()` helper of each process fits. */
type RecordMetric = (name: string, value: number, opts: { unit: string; type: 'gauge' }) => void;

/** Turns the times a sampler ran at into the delay to report, or null. */
export function createLagReader(startedAt: number): (now: number) => number | null {
  let expected = startedAt + SAMPLE_MS;
  return (now) => {
    const lag = Math.round(now - expected);
    expected = now + SAMPLE_MS;
    return lag >= MIN_LAG_MS && lag < MAX_LAG_MS ? lag : null;
  };
}

interface EventLoopLagMonitor {
  stop(): void;
}

/** Starts the monitor; its timer never keeps the process alive. */
export function startEventLoopLagMonitor(record: RecordMetric): EventLoopLagMonitor {
  const read = createLagReader(performance.now());
  const timer = setInterval(() => {
    const lag = read(performance.now());
    if (lag !== null) record('process.event_loop.lag', lag, { type: 'gauge', unit: 'ms' });
  }, SAMPLE_MS);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}
