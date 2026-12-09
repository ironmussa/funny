/**
 * Ordinals for at-most-once input (browser panel, terminal).
 *
 * The server drops an input whose ordinal is not above the last one it accepted
 * for the same user and resource, and remembers that ordinal for 10 minutes
 * (`BrowserV1AtMostOnceInputStore`). A page reload loses these counters, so an
 * ordinal never restarts at 1: it is at least the clock in milliseconds times
 * 1000. The reloaded page's inputs stay above the ones the previous page sent,
 * unless that page sent more than 1000 inputs per millisecond on average.
 */
export function createInputOrdinals(now: () => number = Date.now) {
  const last = new Map<string, bigint>();
  return {
    next(key: string): bigint {
      const floor = BigInt(Math.floor(now())) * 1000n;
      const previous = last.get(key) ?? 0n;
      const ordinal = previous >= floor ? previous + 1n : floor;
      last.set(key, ordinal);
      return ordinal;
    },
  };
}
