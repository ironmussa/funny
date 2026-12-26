// The check of `.funny/automations/memory-growth.yaml`: whether the member's own
// runner kept growing in a week, from the memory it records in Abbacchio.
//
//   bun scripts/memory-growth.ts
//
// A process grows when the lowest point of each third of its life is above the
// one before: what garbage collection leaves behind, not a peak. One can grow
// because it had more to do, so a finding needs two, and says how many of the
// ones that lived long enough grew.
//
// Only the runner is judged. The server records no memory
// (`scripts/telemetry-gaps.ts` says so), and a page of Vite's client keeps the
// code that each update replaced, which its telemetry does not tell apart.
// Fails when no runner lived long enough to be judged: that is not "no leak".

import { dayOf, daysAgo, jsonField, jsonText, queryAbbacchio } from './lib/abbacchio-query';

const WINDOW_DAYS = 7;
const QUARTER_MS = 900_000;
/** Three hours: a cache fills and stops growing in less. */
const MIN_QUARTERS = 12;
const MIN_GROWTH = 1.3;
const MIN_GROWTH_BYTES = 50 * 1_048_576;
const MIN_PROCESSES = 2;
const MAX_TYPES = 8;

/** The lowest value of a process in a quarter of an hour. */
export interface QuarterLow {
  process: string | null;
  quarter: number | string;
  bytes: number | string;
}

export interface Growth {
  hours: number;
  fromMb: number;
  toMb: number;
  last: string;
}

const megabytes = (bytes: number) => Math.round(bytes / 1_048_576);

/** How much a process grew, or null when it did not; its quarters in any order. */
export function growthOf(quarters: readonly QuarterLow[]): Growth | null {
  const lows = quarters
    .map(({ quarter, bytes }) => ({ quarter: Number(quarter), bytes: Number(bytes) }))
    .sort((a, b) => a.quarter - b.quarter);
  const third = Math.floor(lows.length / 3);
  const lowest = (part: typeof lows) => Math.min(...part.map(({ bytes }) => bytes));
  const first = lowest(lows.slice(0, third));
  const middle = lowest(lows.slice(third, -third));
  const last = lowest(lows.slice(-third));
  const grew =
    middle > first &&
    last > middle &&
    last >= first * MIN_GROWTH &&
    last - first >= MIN_GROWTH_BYTES;
  if (!grew) return null;
  return {
    hours: Math.round(lows.length / 4),
    fromMb: megabytes(first),
    toMb: megabytes(last),
    last: dayOf((lows.at(-1)?.quarter ?? 0) * QUARTER_MS),
  };
}

/** What the runner's heap held the most of, first and last, in the processes that grew. */
export interface TypeCount {
  type: string | null;
  first: number | string;
  last: number | string;
}

/** The processes that lived long enough, each with its quarters. */
export function judgedProcesses(lows: readonly QuarterLow[]): QuarterLow[][] {
  const named = lows.filter(({ process }) => jsonText(process) !== '');
  return [...Map.groupBy(named, ({ process }) => jsonText(process)).values()].filter(
    ({ length }) => length >= MIN_QUARTERS,
  );
}

/** The finding, with how each process grew, or null when fewer than two did. */
export function growthFinding(
  judged: readonly QuarterLow[][],
  types: readonly TypeCount[],
): string | null {
  const grew = judged.flatMap((quarters) => growthOf(quarters) ?? []);
  if (grew.length < MIN_PROCESSES) return null;
  const objectsAdded = types
    .values()
    .map(({ type, first, last }) => ({ type: jsonText(type), added: Number(last) - Number(first) }))
    .filter(({ added }) => added > 0)
    .toArray()
    .sort((a, b) => b.added - a.added || a.type.localeCompare(b.type))
    .slice(0, MAX_TYPES);
  return JSON.stringify({
    id: 'memory-growth:funny-runtime',
    grew: grew.length,
    judged: judged.length,
    processes: grew.sort((a, b) => b.toMb - b.fromMb - (a.toMb - a.fromMb)).slice(0, 5),
    objectsAdded,
  });
}

if (import.meta.main) {
  const since = daysAgo(WINDOW_DAYS);
  const process = jsonField('attributes', 'service.instance.id');
  const lows = await queryAbbacchio<QuarterLow>(
    `SELECT ${process} AS process, CAST(time_unix_nano / ${QUARTER_MS}000000 AS INTEGER) AS quarter,
            MIN(value) AS bytes
     FROM metrics WHERE time_unix_nano >= ${since}000000
       AND channel = 'funny-runtime' AND name = 'runner.memory.anon_bytes'
     GROUP BY 1, 2`,
  );
  const judged = judgedProcesses(lows);
  if (judged.length === 0) {
    throw new Error('Abbacchio holds no runner that ran for three hours');
  }
  // What the longest-lived runners held at the start and at the end.
  const types = await queryAbbacchio<TypeCount>(
    `SELECT type, SUM(CASE WHEN newest = 0 THEN value ELSE 0 END) AS first,
            SUM(CASE WHEN newest = 1 THEN value ELSE 0 END) AS last FROM (
       SELECT ${jsonField('m.attributes', 'type')} AS type, m.value AS value,
              CASE WHEN m.time_unix_nano = edge.last THEN 1 ELSE 0 END AS newest
       FROM metrics m JOIN (
         SELECT ${process} AS process, MIN(time_unix_nano) AS first, MAX(time_unix_nano) AS last FROM metrics
         WHERE channel = 'funny-runtime' AND name = 'runner.memory.heap_objects_by_type'
           AND time_unix_nano >= ${since}000000
         GROUP BY 1 HAVING MAX(time_unix_nano) - MIN(time_unix_nano) >= ${MIN_QUARTERS * QUARTER_MS}000000
       ) edge ON edge.process = ${jsonField('m.attributes', 'service.instance.id')}
             AND m.time_unix_nano IN (edge.first, edge.last)
       WHERE m.channel = 'funny-runtime' AND m.name = 'runner.memory.heap_objects_by_type') AS edges
     GROUP BY type`,
  );
  const finding = growthFinding(judged, types);
  if (finding) console.log(finding);
}
