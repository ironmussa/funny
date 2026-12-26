// The check of `.funny/automations/telemetry-gaps.yaml`: the log lines that bury
// the rest, and what the member's own funny does not say, from a week in Abbacchio.
//
//   bun scripts/telemetry-gaps.ts
//
// Five kinds of finding:
//   noisy-log:<process>:<message>     one message is a large part of all its logs
//   no-memory-metric:<process>        nothing would show a leak
//   errors-without-trace:<process>    nobody can tell what led to them
//   metrics-without-unit:<process>    a duration cannot be told from a count
//   wrong-unit:<process>              metrics in bytes that count something else
//
// What only Vite's dev server prints is left out. An error itself is the work of
// `production-errors`. Fails when a process logged nothing: that is not "quiet".

import { daysAgo, queryAbbacchio } from './lib/abbacchio-query';
import { publicText } from './lib/public-text';

const CHANNELS = ['funny-server', 'funny-runtime', 'funny-client'];
const WINDOW_DAYS = 7;
const MIN_LINES = 500;
const MIN_SHARE = 0.05;
/** With fewer errors than this, the ones without a trace say little. */
const MIN_ERRORS = 20;
const MAX_LISTED = 15;

/** A message is known by its start: what follows is often an id. */
const START_CHARS = 30;

const LEVELS = new Map([
  [10, 'trace'],
  [20, 'debug'],
  [30, 'info'],
  [40, 'warn'],
  [50, 'error'],
  [60, 'fatal'],
]);

/** The lines of a process with one start, and one of them. */
export interface LoggedLine {
  channel: string;
  level: number | string;
  namespace: string | null;
  start: string;
  example: string;
  times: number | string;
}

/** The findings for the messages that fill the logs, the most frequent first; `totals` by process. */
export function noisyFindings(
  lines: readonly LoggedLine[],
  totals: ReadonlyMap<string, number>,
): string[] {
  return lines
    .values()
    .map((line) => ({
      ...line,
      times: Number(line.times),
      share: Number(line.times) / (totals.get(line.channel) ?? Infinity),
    }))
    .filter(({ times, share }) => times >= MIN_LINES && share >= MIN_SHARE)
    .toArray()
    .sort((a, b) => b.times - a.times || a.start.localeCompare(b.start))
    .map(({ channel, level, namespace, start, example, times, share }) =>
      JSON.stringify({
        id: `noisy-log:${channel}:${publicText(start)}`,
        times,
        percent: Math.round(100 * share),
        level: LEVELS.get(Number(level)) ?? String(level),
        namespace: namespace ?? '',
        example: publicText(example),
      }),
    );
}

export interface ErrorTraces {
  channel: string;
  namespace: string | null;
  errors: number | string;
  traced: number | string;
}

export interface MetricUnit {
  channel: string;
  name: string;
  unit: string | null;
}

const listed = (names: readonly string[]) => ({
  count: names.length,
  metrics: names.toSorted().slice(0, MAX_LISTED),
});

/** The findings for what is missing. */
export function gapFindings(
  errors: readonly ErrorTraces[],
  metrics: readonly MetricUnit[],
): string[] {
  return CHANNELS.flatMap((channel) => {
    const findings: { id: string }[] = [];
    const own = metrics.filter((metric) => metric.channel === channel);
    const names = (keep: (metric: MetricUnit) => boolean) =>
      own.flatMap((metric) => (keep(metric) ? metric.name : []));

    if (!own.some(({ name }) => /memory|rss|heap/.test(name))) {
      findings.push({ id: `no-memory-metric:${channel}` });
    }
    const logged = errors.filter((row) => row.channel === channel);
    const sum = (key: 'errors' | 'traced', rows = logged) =>
      rows.reduce((total, row) => total + Number(row[key]), 0);
    if (sum('errors') >= MIN_ERRORS && sum('traced') < sum('errors') / 2) {
      findings.push({
        id: `errors-without-trace:${channel}`,
        ...{ errors: sum('errors'), withTrace: sum('traced') },
        namespaces: logged
          .flatMap((row) => (Number(row.traced) < Number(row.errors) ? (row.namespace ?? '') : []))
          .sort()
          .slice(0, MAX_LISTED),
      });
    }
    const unitless = names(({ unit }) => !unit);
    if (unitless.length > 0) {
      findings.push({ id: `metrics-without-unit:${channel}`, ...listed(unitless) });
    }
    const notBytes = names(({ name, unit }) => unit === 'By' && !/bytes?$/.test(name));
    if (notBytes.length > 0) {
      findings.push({ id: `wrong-unit:${channel}`, ...listed(notBytes) });
    }
    return findings.map((finding) => JSON.stringify(finding));
  });
}

if (import.meta.main) {
  const since = daysAgo(WINDOW_DAYS);
  const inChannels = `channel IN (${CHANNELS.map((channel) => `'${channel}'`).join(', ')})`;
  const [totals, frequent, errors, metrics] = await Promise.all([
    queryAbbacchio<{ channel: string; lines: number | string }>(
      `SELECT channel, COUNT(*) AS lines FROM logs
       WHERE ${inChannels} AND time >= ${since} AND msg NOT LIKE '[vite]%' GROUP BY channel`,
    ),
    queryAbbacchio<LoggedLine>(
      `SELECT channel, MAX(level) AS level, MAX(namespace) AS namespace, SUBSTR(msg, 1, ${START_CHARS}) AS start,
              MIN(msg) AS example, COUNT(*) AS times FROM logs
       WHERE ${inChannels} AND time >= ${since} AND msg NOT LIKE '[vite]%'
       GROUP BY channel, SUBSTR(msg, 1, ${START_CHARS})
       HAVING COUNT(*) >= ${MIN_LINES}`,
    ),
    queryAbbacchio<ErrorTraces>(
      `SELECT channel, namespace, COUNT(*) AS errors,
              SUM(CASE WHEN trace_id IS NULL OR trace_id = '' THEN 0 ELSE 1 END) AS traced
       FROM logs WHERE ${inChannels} AND level >= 50 AND time >= ${since}
       GROUP BY channel, namespace`,
    ),
    queryAbbacchio<MetricUnit>(
      `SELECT channel, name, MAX(unit) AS unit FROM metrics
       WHERE ${inChannels} AND time_unix_nano >= ${since}000000 GROUP BY channel, name`,
    ),
  ]);
  const silent = CHANNELS.filter((name) => !totals.some(({ channel }) => channel === name));
  if (silent.length > 0) throw new Error(`Abbacchio holds no log of ${silent.join(', ')}`);
  const lines = new Map(totals.map((total) => [total.channel, Number(total.lines)]));
  for (const finding of [...noisyFindings(frequent, lines), ...gapFindings(errors, metrics)]) {
    console.log(finding);
  }
}
