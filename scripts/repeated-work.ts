// The check of `.funny/automations/repeated-work.yaml`: work that the member's own
// funny did many times in a week where once might do, from Abbacchio.
//
//   bun scripts/repeated-work.ts
//
// Three kinds of finding:
//   repeated-child:<process>:<parent> > <child>   one operation started another 10 times or more
//   busy-request:<method> <route>                 the client asked for it all the time, for hours
//   github-polling:<process>:<route>              GitHub kept answering that nothing changed
//
// Counts, not durations: a busy machine or Vite's slow client does not change them.
// Fails when nothing was recorded: that is not "nothing is repeated".

import { dayOf, daysAgo, jsonField, jsonText, queryAbbacchio } from './lib/abbacchio-query';
import { publicRoute } from './lib/public-text';

const WINDOW_DAYS = 7;

const MIN_CHILDREN = 10;
const MIN_PARENTS = 10;

/** One every 15 seconds; a person who works does not keep that up for hours. */
const BUSY_PER_HOUR = 240;
const MIN_BUSY_HOURS = 5;
/** With this share of "not modified" the caller asks more often than the answer changes. */
const MIN_UNCHANGED = 0.8;

const HOUR_NANOS = 3_600_000_000_000;

export interface RepeatedChild {
  channel: string;
  parent: string;
  child: string;
  parents: number | string;
  most: number | string;
  /** All the children of those parents. */
  total: number | string;
  total_ms: number | string;
  last: number | string;
}

/** The findings for the children, the ones that took more time first. */
export function childFindings(rows: readonly RepeatedChild[]): string[] {
  return rows
    .filter(({ parents }) => Number(parents) >= MIN_PARENTS)
    .toSorted((a, b) => Number(b.total_ms) - Number(a.total_ms))
    .map(({ channel, parent, child, parents, most, total, total_ms, last }) =>
      JSON.stringify({
        id: `repeated-child:${channel}:${parent} > ${child}`,
        parents: Number(parents),
        mostUnderOne: Number(most),
        meanUnderOne: Math.round(Number(total) / Number(parents)),
        meanChildMs: Math.round(Number(total_ms) / Number(total)),
        last: dayOf(Number(last)),
      }),
    );
}

/** The requests to one route. */
export interface RouteUse {
  channel: string;
  method: string | null;
  route: string | null;
  /** How many in each hour with any: `hour:requests`, with commas between them. */
  by_hour: string;
  /** GitHub's answers "not modified". */
  unchanged: number | string;
}

/** The requests of each hour to routes that are one without their ids: an hour they share is one hour. */
function requestsByHour(uses: readonly RouteUse[]): number[] {
  const hours = new Map<string, number>();
  for (const { by_hour } of uses) {
    for (const entry of by_hour.split(',')) {
      const [hour = '', requests] = entry.split(':');
      hours.set(hour, (hours.get(hour) ?? 0) + Number(requests));
    }
  }
  return [...hours.values()];
}

/** The findings for the routes, the busiest first. */
export function routeFindings(uses: readonly RouteUse[]): string[] {
  const routes = Map.groupBy(uses, ({ channel, method, route }) => {
    const request = `${jsonText(method)} ${publicRoute(jsonText(route))}`;
    return channel === 'funny-client'
      ? `busy-request:${request}`
      : `github-polling:${channel}:${request}`;
  });
  return routes
    .entries()
    .map(([id, all]) => {
      const hours = requestsByHour(all);
      const requests = hours.reduce((sum, count) => sum + count, 0);
      const unchanged = all.reduce((sum, use) => sum + Number(use.unchanged), 0);
      return {
        id,
        requests,
        activeHours: hours.length,
        busyHours: hours.filter((count) => count >= BUSY_PER_HOUR).length,
        mostInAnHour: Math.max(...hours),
        ...(id.startsWith('github-polling:') && {
          unchangedPercent: Math.round((100 * unchanged) / requests),
        }),
      };
    })
    .filter(
      ({ busyHours, unchangedPercent }) =>
        busyHours >= MIN_BUSY_HOURS && (unchangedPercent ?? 100) >= MIN_UNCHANGED * 100,
    )
    .toArray()
    .sort((a, b) => b.requests - a.requests || a.id.localeCompare(b.id))
    .map((finding) => JSON.stringify(finding));
}

/**
 * The requests since a moment in epoch milliseconds, one row per route: a row
 * per route and hour is more than one query may answer after a busy week.
 */
export function routesSql(since: number): string {
  const field = (key: string) => jsonField('attributes', key);
  return `SELECT channel, method, route, SUM(unchanged) AS unchanged,
                 GROUP_CONCAT(CAST(clock_hour AS VARCHAR) || ':' || CAST(requests AS VARCHAR), ',') AS by_hour
          FROM (
            SELECT channel, method, route, clock_hour, SUM(requests) AS requests, SUM(unchanged) AS unchanged FROM (
              SELECT channel, ${field('method')} AS method, COALESCE(${field('route')}, ${field('path')}) AS route,
                     CAST(time_unix_nano / ${HOUR_NANOS} AS INTEGER) AS clock_hour, value AS requests,
                     CASE WHEN CAST(${field('status')} AS VARCHAR) = '304' OR CAST(${field('outcome')} AS VARCHAR) LIKE '%revalidated%'
                          THEN value ELSE 0 END AS unchanged
              FROM metrics WHERE time_unix_nano >= ${since}000000
                AND ((channel = 'funny-server' AND name = 'github.app_request')
                  OR (channel = 'funny-runtime' AND name = 'github.api.calls'))
              UNION ALL
              SELECT channel, ${field('method')}, ${field('path')},
                     CAST(time_unix_nano / ${HOUR_NANOS} AS INTEGER), 1, 0
              FROM metrics WHERE time_unix_nano >= ${since}000000
                AND channel = 'funny-client' AND name = 'http.client.duration') AS calls
            GROUP BY channel, method, route, clock_hour) AS by_clock
          GROUP BY channel, method, route`;
}

if (import.meta.main) {
  const since = daysAgo(WINDOW_DAYS);
  const [children, routes] = await Promise.all([
    queryAbbacchio<RepeatedChild>(
      `SELECT p.channel AS channel, p.name AS parent, c.name AS child, COUNT(*) AS parents,
              MAX(c.n) AS most, SUM(c.n) AS total, SUM(c.ms) AS total_ms, MAX(p.start_time_ms) AS last
       FROM (SELECT trace_id, parent_span_id, name, COUNT(*) AS n, SUM(duration_ms) AS ms FROM traces
             WHERE channel IN ('funny-server', 'funny-runtime') AND start_time_ms >= ${since}
             GROUP BY trace_id, parent_span_id, name HAVING COUNT(*) >= ${MIN_CHILDREN}) c
       JOIN traces p ON p.trace_id = c.trace_id AND p.span_id = c.parent_span_id
       GROUP BY p.channel, p.name, c.name`,
    ),
    queryAbbacchio<RouteUse>(routesSql(since)),
  ]);
  if (routes.length === 0) throw new Error('Abbacchio holds no request of funny to look at');
  for (const finding of [...childFindings(children), ...routeFindings(routes)])
    console.log(finding);
}
