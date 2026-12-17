/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: value-object
 * @domain layer: shared
 *
 * Calendar periods of the factory's figures (openspec
 * factory-outcomes-over-time, D3): an ISO week (from Monday) or a calendar
 * month, both in UTC. A run belongs to the period it started in. Pure.
 */

import { z } from 'zod';

export const FACTORY_OUTCOME_PERIODS = ['week', 'month'] as const;
export const factoryOutcomePeriodSchema = z.enum(FACTORY_OUTCOME_PERIODS);
export type FactoryOutcomePeriod = z.infer<typeof factoryOutcomePeriodSchema>;

/** How many periods a series may ask for, per kind. */
export const MAX_OUTCOME_PERIODS: Record<FactoryOutcomePeriod, number> = { week: 26, month: 12 };

const DAY_MS = 24 * 60 * 60 * 1000;

/** The start (in ms, UTC) of the period that holds `ms`. */
export function periodStartOf(period: FactoryOutcomePeriod, ms: number): number {
  const date = new Date(ms);
  if (period === 'month') return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  const midnight = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  // getUTCDay: Sunday 0 … Saturday 6; an ISO week starts on Monday.
  const sinceMonday = (date.getUTCDay() + 6) % 7;
  return midnight - sinceMonday * DAY_MS;
}

/** The start of the period after the one starting at `start`. */
export function nextPeriodStart(period: FactoryOutcomePeriod, start: number): number {
  if (period === 'week') return start + 7 * DAY_MS;
  const date = new Date(start);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
}

/** The start of the period before the one starting at `start`. */
function previousPeriodStart(period: FactoryOutcomePeriod, start: number): number {
  if (period === 'week') return start - 7 * DAY_MS;
  const date = new Date(start);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1);
}

export interface PeriodRange {
  /** Inclusive start, ms UTC. */
  from: number;
  /** Exclusive end, ms UTC. */
  to: number;
}

/** The period of kind `period` that holds `start` (any instant inside it). */
export function periodRangeOf(period: FactoryOutcomePeriod, start: number): PeriodRange {
  const from = periodStartOf(period, start);
  return { from, to: nextPeriodStart(period, from) };
}

/** The last `count` periods up to and including the current one, oldest first. */
export function lastPeriods(
  period: FactoryOutcomePeriod,
  count: number,
  now: number,
): PeriodRange[] {
  const ranges: PeriodRange[] = [];
  let from = periodStartOf(period, now);
  for (let i = 0; i < count; i += 1) {
    ranges.unshift({ from, to: nextPeriodStart(period, from) });
    from = previousPeriodStart(period, from);
  }
  return ranges;
}
