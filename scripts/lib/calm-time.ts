// Leaves out of the telemetry what the machine did while tests, type checks or
// builds ran on it: everything is slow then, and it says nothing about funny.
// `scripts/run-tests.ts` and `funny_run_checks` record when each one ended and
// how long it took.

import { queryAbbacchio } from './abbacchio-query';

/** Two runs closer than this are one: the machine does not calm down in between. */
const GAP_MS = 30_000;

export interface Interval {
  start: number;
  end: number;
}

/** The intervals in order, the ones that touch or almost do as one. */
export function mergedIntervals(intervals: readonly Interval[]): Interval[] {
  const merged: Interval[] = [];
  for (const { start, end } of intervals.toSorted((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && start <= last.end + GAP_MS) last.end = Math.max(last.end, end);
    else merged.push({ start, end });
  }
  return merged;
}

export interface CalmTime {
  /** Goes after `WITH`: the table the condition reads. */
  table: string;
  /** The condition that a moment, in epoch milliseconds, was not in a run. */
  during(moment: string): string;
}

/** The SQL for a set of intervals. */
export function calmOutside(intervals: readonly Interval[]): CalmTime {
  // A table cannot be empty in `VALUES`; nothing was recorded at 0.
  const rows = [{ start: 0, end: 0 }, ...intervals].map(
    ({ start, end }) => `(${Math.floor(start)}, ${Math.ceil(end)})`,
  );
  return {
    table: `busy(busy_from, busy_to) AS (VALUES ${rows.join(', ')})`,
    during: (moment) =>
      `NOT EXISTS (SELECT 1 FROM busy WHERE ${moment} BETWEEN busy_from AND busy_to)`,
  };
}

/** The time since `since` (epoch milliseconds) in which no test, type check or build ran. */
export async function calmTime(since: number): Promise<CalmTime> {
  const runs = await queryAbbacchio<{ ended: number | string; took: number | string }>(
    `SELECT time_unix_nano / 1000000 AS ended, value AS took FROM metrics
     WHERE time_unix_nano >= ${since}000000
       AND ((channel = 'funny-tests' AND name = 'tests.suite.duration_ms')
         OR (channel = 'funny-runtime' AND name = 'checks.run.duration'))`,
  );
  return calmOutside(
    mergedIntervals(
      runs.map(({ ended, took }) => ({ start: Number(ended) - Number(took), end: Number(ended) })),
    ),
  );
}
