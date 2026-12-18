/**
 * Calendar periods of the factory's figures and the outcome inputs (openspec
 * factory-outcomes-over-time, D3).
 */
import { describe, expect, test } from 'bun:test';

import { lastPeriods, periodRangeOf, periodStartOf } from '../contracts/factory-outcome-periods.js';
import {
  factoryOutcomeSeriesInputSchema,
  factoryOutcomesInputSchema,
  outcomesSelectionOf,
} from '../contracts/factory-outcomes.js';

const iso = (ms: number) => new Date(ms).toISOString();
const at = (value: string) => Date.parse(value);

describe('periodStartOf', () => {
  test('a run started on a Sunday belongs to the week that began the Monday before', () => {
    // 2026-12-13 is a Sunday; the merge on Tuesday the 15th is in the next week.
    expect(iso(periodStartOf('week', at('2026-12-13T23:30:00.000Z')))).toBe(
      '2026-12-07T00:00:00.000Z',
    );
    expect(iso(periodStartOf('week', at('2026-12-15T09:00:00.000Z')))).toBe(
      '2026-12-14T00:00:00.000Z',
    );
  });

  test('a week across a year boundary starts in the old year', () => {
    // 2027-01-01 is a Friday.
    expect(iso(periodStartOf('week', at('2027-01-01T12:00:00.000Z')))).toBe(
      '2026-12-28T00:00:00.000Z',
    );
    expect(iso(periodStartOf('month', at('2027-01-01T12:00:00.000Z')))).toBe(
      '2027-01-01T00:00:00.000Z',
    );
  });

  test('a week that spans two months is one week; each month starts on its first day', () => {
    const range = periodRangeOf('week', at('2026-12-01T10:00:00.000Z'));
    expect(iso(range.from)).toBe('2026-11-30T00:00:00.000Z');
    expect(iso(range.to)).toBe('2026-12-07T00:00:00.000Z');
    const month = periodRangeOf('month', at('2026-11-30T10:00:00.000Z'));
    expect(iso(month.from)).toBe('2026-11-01T00:00:00.000Z');
    expect(iso(month.to)).toBe('2026-12-01T00:00:00.000Z');
  });
});

describe('lastPeriods', () => {
  test('the last three months, oldest first, ending with the current one', () => {
    const ranges = lastPeriods('month', 3, at('2027-01-15T00:00:00.000Z'));
    expect(ranges.map((range) => iso(range.from))).toEqual([
      '2026-11-01T00:00:00.000Z',
      '2026-12-01T00:00:00.000Z',
      '2027-01-01T00:00:00.000Z',
    ]);
  });
});

describe('outcome inputs', () => {
  test('a window or a period, never both', () => {
    expect(factoryOutcomesInputSchema.safeParse({ projectId: 'p' }).success).toBe(true);
    expect(
      factoryOutcomesInputSchema.safeParse({ projectId: 'p', period: 'week', start: '2026-12-07' })
        .success,
    ).toBe(true);
    expect(
      factoryOutcomesInputSchema.safeParse({
        projectId: 'p',
        windowDays: 30,
        period: 'week',
        start: '2026-12-07',
      }).success,
    ).toBe(false);
    expect(factoryOutcomesInputSchema.safeParse({ projectId: 'p', period: 'week' }).success).toBe(
      false,
    );
  });

  test('the selection defaults to the 30-day window', () => {
    expect(outcomesSelectionOf({})).toEqual({ windowDays: 30 });
    expect(outcomesSelectionOf({ period: 'month', start: '2026-12-01' })).toEqual({
      period: 'month',
      start: '2026-12-01',
    });
  });

  test('a series asks for at most 26 weeks or 12 months', () => {
    const parse = (period: 'week' | 'month', count: number) =>
      factoryOutcomeSeriesInputSchema.safeParse({ projectId: 'p', period, count }).success;
    expect(parse('week', 26)).toBe(true);
    expect(parse('week', 27)).toBe(false);
    expect(parse('month', 12)).toBe(true);
    expect(parse('month', 13)).toBe(false);
  });
});
