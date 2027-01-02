/**
 * @domain subdomain: Analytics
 * @domain subdomain-type: generic
 * @domain type: app-service
 * @domain layer: application
 * @domain depends: Database
 *
 * Query logic for overview and timeline analytics.
 */

import type { AnalyticsOverview, AnalyticsTimeline } from '@funny/shared/contracts/analytics';
import { eq, and, gte, lt, sql } from 'drizzle-orm';

import { db, dbAll, dbGet, dbDialect, schema } from '../db/index.js';

type GroupBy = 'day' | 'week' | 'month' | 'year';

/**
 * Converts a browser getTimezoneOffset() value (minutes) to a timezone modifier
 * string. getTimezoneOffset() returns positive values for west of UTC (e.g. 300
 * for UTC-5) so we negate it before formatting.
 */
export function tzOffsetToModifier(offsetMinutes: number): string {
  const total = -offsetMinutes;
  const sign = total >= 0 ? '+' : '-';
  const abs = Math.abs(total);
  const h = String(Math.floor(abs / 60)).padStart(2, '0');
  const m = String(abs % 60).padStart(2, '0');
  return `${sign}${h}:${m}`;
}

/**
 * Returns a SQL expression that buckets a date column by the requested
 * granularity, in the caller's local time (`offsetMinutes` is a browser
 * getTimezoneOffset() value).
 *
 * Group and order by the selected alias (`bucketAlias`), never by this
 * expression again: it carries a bound parameter, and Postgres treats a second
 * copy (a different `$n`) as a different expression and rejects the query.
 */
function dateBucket(column: any, groupBy: GroupBy, offsetMinutes: number) {
  if (dbDialect === 'pg') {
    // Columns hold ISO-8601 UTC strings. Read them as instants, take the UTC
    // wall time and shift it by the caller's offset. (`AT TIME ZONE '+05:00'`
    // would use POSIX rules, where '+05:00' means five hours WEST of UTC.)
    const local = sql`(((${column})::timestamptz AT TIME ZONE 'UTC') + make_interval(mins => ${-Math.round(offsetMinutes)}::int))`;
    switch (groupBy) {
      case 'week':
        return sql<string>`to_char(${local}, 'IYYY-"W"IW')`;
      case 'month':
        return sql<string>`to_char(${local}, 'YYYY-MM')`;
      case 'year':
        return sql<string>`to_char(${local}, 'YYYY')`;
      case 'day':
      default:
        return sql<string>`to_char(${local}, 'YYYY-MM-DD')`;
    }
  }

  // SQLite: use strftime / datetime modifiers
  const tzMod = tzOffsetToModifier(offsetMinutes);
  switch (groupBy) {
    case 'week':
      return sql<string>`strftime('%Y-W%W', datetime(${column}, ${tzMod}))`;
    case 'month':
      return sql<string>`strftime('%Y-%m', datetime(${column}, ${tzMod}))`;
    case 'year':
      return sql<string>`strftime('%Y', datetime(${column}, ${tzMod}))`;
    case 'day':
    default:
      return sql<string>`DATE(${column}, ${tzMod})`;
  }
}

const bucketAlias = sql`${sql.identifier('date')}`;

/** COUNT that answers a number on both dialects (Postgres returns bigint as a string). */
function countOf(expr = sql`*`) {
  return sql<number>`COUNT(${expr})`.mapWith(Number);
}

export function getDateRange(
  timeRange?: string,
  _offsetMinutes = 0,
  startDate?: string,
  endDate?: string,
) {
  const now = new Date();
  const end = endDate ? new Date(endDate) : now;

  let start: Date;
  switch (timeRange) {
    case 'day':
      start = new Date(now);
      start.setDate(start.getDate() - 1);
      break;
    case 'week':
      start = new Date(now);
      start.setDate(start.getDate() - 7);
      break;
    case 'all':
      start = new Date(0);
      break;
    case 'month':
    default:
      start = startDate ? new Date(startDate) : new Date(now);
      if (!startDate) start.setMonth(start.getMonth() - 1);
      break;
  }

  return { start: start.toISOString(), end: end.toISOString() };
}

/** Build base Drizzle filters for analytics queries. */
function baseFiltersFor(opts: { projectId?: string; userId: string }) {
  const filters: ReturnType<typeof eq>[] = [];
  if (opts.projectId) {
    filters.push(eq(schema.threads.projectId, opts.projectId));
  }
  filters.push(eq(schema.threads.userId, opts.userId));
  return filters;
}

/** Count stage transitions to a given stage within a date range. */
async function countTransitionsTo(
  stage: string,
  baseFilters: ReturnType<typeof eq>[],
  range: { start: string; end: string },
) {
  const result = await dbGet(
    db
      .select({ count: countOf(sql`DISTINCT ${schema.stageHistory.threadId}`) })
      .from(schema.stageHistory)
      .innerJoin(schema.threads, eq(schema.stageHistory.threadId, schema.threads.id))
      .where(
        and(
          ...baseFilters,
          eq(schema.stageHistory.toStage, stage),
          gte(schema.stageHistory.changedAt, range.start),
          lt(schema.stageHistory.changedAt, range.end),
        ),
      ),
  );
  return result?.count ?? 0;
}

// ── Public API ──────────────────────────────────────────────────

export interface OverviewParams {
  userId: string;
  projectId?: string;
  timeRange?: string;
  offsetMinutes?: number;
}

/** Stage → how many threads are in it now (every stage present, 0 when empty). */
interface StageDistribution {
  [stage: string]: number;
}

export async function getOverview(params: OverviewParams): Promise<AnalyticsOverview> {
  const { userId, projectId, timeRange, offsetMinutes = 0 } = params;
  const range = getDateRange(timeRange, offsetMinutes);
  const filters = baseFiltersFor({ projectId, userId });

  // Run all independent queries in parallel
  const [
    stageRows,
    archivedResult,
    dailyByModel,
    completedResult,
    movedToPlanningCount,
    movedToReviewCount,
    movedToDoneCount,
    movedToArchivedCount,
  ] = await Promise.all([
    // Stage distribution of threads created within the selected time range
    dbAll(
      db
        .select({
          stage: schema.threads.stage,
          count: countOf(),
        })
        .from(schema.threads)
        .where(
          and(
            ...filters,
            eq(schema.threads.archived, 0),
            gte(schema.threads.createdAt, range.start),
            lt(schema.threads.createdAt, range.end),
          ),
        )
        .groupBy(schema.threads.stage),
    ),
    dbGet(
      db
        .select({ count: countOf() })
        .from(schema.threads)
        .where(
          and(
            ...filters,
            eq(schema.threads.archived, 1),
            gte(schema.threads.createdAt, range.start),
            lt(schema.threads.createdAt, range.end),
          ),
        ),
    ),
    // Threads created in time range
    dbAll(
      db
        .select({
          date: dateBucket(schema.threads.createdAt, 'day', offsetMinutes).as('date'),
          model: schema.threads.model,
          count: countOf(),
          cost: sql<number>`SUM(${schema.threads.cost})`.mapWith(Number),
        })
        .from(schema.threads)
        .where(
          and(
            ...filters,
            gte(schema.threads.createdAt, range.start),
            lt(schema.threads.createdAt, range.end),
          ),
        )
        .groupBy(bucketAlias, schema.threads.model)
        .orderBy(bucketAlias, schema.threads.model),
    ),
    // Threads completed in time range
    dbGet(
      db
        .select({ count: countOf() })
        .from(schema.threads)
        .where(
          and(
            ...filters,
            sql`${schema.threads.completedAt} IS NOT NULL`,
            gte(schema.threads.completedAt, range.start),
            lt(schema.threads.completedAt, range.end),
          ),
        ),
    ),
    countTransitionsTo('planning', filters, range),
    countTransitionsTo('review', filters, range),
    countTransitionsTo('done', filters, range),
    countTransitionsTo('archived', filters, range),
  ]);

  const distribution: StageDistribution = {
    backlog: 0,
    planning: 0,
    in_progress: 0,
    review: 0,
    done: 0,
    archived: archivedResult?.count ?? 0,
  };
  for (const row of stageRows) {
    distribution[row.stage] = row.count;
  }

  return {
    currentStageDistribution: distribution,
    dailyByModel,
    createdCount: dailyByModel.reduce((sum, row) => sum + row.count, 0),
    completedCount: completedResult?.count ?? 0,
    movedToPlanningCount,
    movedToReviewCount,
    movedToDoneCount,
    movedToArchivedCount,
    totalCost: dailyByModel.reduce((sum, row) => sum + row.cost, 0),
    timeRange: range,
  };
}

export interface TimelineParams {
  userId: string;
  projectId?: string;
  timeRange?: string;
  groupBy?: string;
  offsetMinutes?: number;
}

/** Get timeline by-date bucket for a specific stage transition. */
async function stageTransitionsByDate(
  stage: string,
  baseFilters: ReturnType<typeof eq>[],
  range: { start: string; end: string },
  groupBy: GroupBy,
  offsetMinutes: number,
) {
  const bucket = dateBucket(schema.stageHistory.changedAt, groupBy, offsetMinutes);
  return dbAll(
    db
      .select({
        date: bucket.as('date'),
        count: countOf(sql`DISTINCT ${schema.stageHistory.threadId}`),
      })
      .from(schema.stageHistory)
      .innerJoin(schema.threads, eq(schema.stageHistory.threadId, schema.threads.id))
      .where(
        and(
          ...baseFilters,
          eq(schema.stageHistory.toStage, stage),
          gte(schema.stageHistory.changedAt, range.start),
          lt(schema.stageHistory.changedAt, range.end),
        ),
      )
      .groupBy(bucketAlias)
      .orderBy(bucketAlias),
  );
}

export async function getTimeline(params: TimelineParams): Promise<AnalyticsTimeline> {
  const { userId, projectId, timeRange, groupBy: gb = 'day', offsetMinutes = 0 } = params;
  // SAFETY: dateBucket's switches send any value outside GroupBy to their 'day' default.
  const groupBy = gb as GroupBy;
  const range = getDateRange(timeRange, offsetMinutes);
  const filters = baseFiltersFor({ projectId, userId });

  // Run all independent timeline queries in parallel
  const createdBucket = dateBucket(schema.threads.createdAt, groupBy, offsetMinutes);
  const completedBucket = dateBucket(schema.threads.completedAt, groupBy, offsetMinutes);

  const [
    createdByDate,
    completedByDate,
    movedToPlanningByDate,
    movedToReviewByDate,
    movedToDoneByDate,
    movedToArchivedByDate,
  ] = await Promise.all([
    dbAll(
      db
        .select({ date: createdBucket.as('date'), count: countOf() })
        .from(schema.threads)
        .where(
          and(
            ...filters,
            gte(schema.threads.createdAt, range.start),
            lt(schema.threads.createdAt, range.end),
          ),
        )
        .groupBy(bucketAlias)
        .orderBy(bucketAlias),
    ),
    dbAll(
      db
        .select({ date: completedBucket.as('date'), count: countOf() })
        .from(schema.threads)
        .where(
          and(
            ...filters,
            sql`${schema.threads.completedAt} IS NOT NULL`,
            gte(schema.threads.completedAt, range.start),
            lt(schema.threads.completedAt, range.end),
          ),
        )
        .groupBy(bucketAlias)
        .orderBy(bucketAlias),
    ),
    stageTransitionsByDate('planning', filters, range, groupBy, offsetMinutes),
    stageTransitionsByDate('review', filters, range, groupBy, offsetMinutes),
    stageTransitionsByDate('done', filters, range, groupBy, offsetMinutes),
    stageTransitionsByDate('archived', filters, range, groupBy, offsetMinutes),
  ]);

  return {
    createdByDate,
    completedByDate,
    movedToPlanningByDate,
    movedToReviewByDate,
    movedToDoneByDate,
    movedToArchivedByDate,
    timeRange: range,
    groupBy,
  };
}
