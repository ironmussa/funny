/**
 * The factory's figures per period (openspec factory-outcomes-over-time, D9):
 * an empty period, an open period, and the period picker of the breakdown.
 */
import { describe, expect, test, vi } from 'bun:test';

import type { FactoryOutcomeSeriesResponse } from '@funny/shared/contracts/factory-outcomes';
import { fireEvent, render, screen } from '@testing-library/react';

import { FactoryOutcomeBreakdownTable } from '@/components/factory-board/FactoryOutcomeBreakdown';
import { FactoryOutcomeSeriesTable } from '@/components/factory-board/FactoryOutcomeSeries';

const FIGURES = {
  runs: 10,
  mergedRuns: 7,
  firstReviewPassed: 6,
  firstReviewTotal: 8,
  firstReviewPassRate: 0.75,
  meanAgentFixes: 1.2,
  ciRedRounds: 3,
  medianTimeToMergeMs: 3_600_000,
  costTotalUsd: 14,
  costMeanUsd: 1.4,
  costPerMergedRunUsd: 2,
  withCost: 10,
  meanPersonWaits: 0.3,
  medianPersonWaitMs: 600_000,
  mergedWithoutPerson: 5,
  personWaitRuns: 10,
  scores: [{ scorerName: 'fixes-issue', scored: 4, passed: 3, passRate: 0.75 }],
};

const SERIES: FactoryOutcomeSeriesResponse = {
  period: 'week',
  periods: [
    {
      start: '2026-11-30T00:00:00.000Z',
      end: '2026-12-07T00:00:00.000Z',
      empty: false,
      open: false,
      figures: FIGURES,
      flowVersions: ['aaaa1111bbbb2222cccc3333dddd4444eeee5555'],
      models: ['claude/sonnet'],
    },
    {
      start: '2026-12-07T00:00:00.000Z',
      end: '2026-12-14T00:00:00.000Z',
      empty: true,
      open: false,
      figures: null,
      flowVersions: [],
      models: [],
    },
    {
      start: '2026-12-14T00:00:00.000Z',
      end: '2026-12-21T00:00:00.000Z',
      empty: false,
      open: true,
      figures: { ...FIGURES, runs: 2, mergedRuns: 1 },
      flowVersions: ['aaaa1111bbbb2222cccc3333dddd4444eeee5555'],
      models: ['claude/opus'],
    },
  ],
};

describe('FactoryOutcomeSeriesTable', () => {
  test('one row per period, the empty one says so and the open one is marked', () => {
    const onPeriodChange = vi.fn();
    render(
      <FactoryOutcomeSeriesTable data={SERIES} period="week" onPeriodChange={onPeriodChange} />,
    );
    const first = screen.getByTestId('factory-outcome-series-row-2026-11-30');
    expect(first).toHaveTextContent('70% (7/10)');
    expect(first).toHaveTextContent('$2.00');
    expect(first).toHaveTextContent('5/7');
    expect(first).toHaveTextContent('75% (3/4)');
    expect(first).toHaveTextContent('aaaa111');
    expect(screen.getByTestId('factory-outcome-series-empty-2026-12-07')).toBeInTheDocument();
    expect(screen.getByTestId('factory-outcome-series-open-2026-12-14')).toBeInTheDocument();
    expect(screen.queryByTestId('factory-outcome-series-open-2026-11-30')).toBeNull();

    fireEvent.click(screen.getByTestId('factory-outcome-series-month'));
    expect(onPeriodChange).toHaveBeenCalledWith('month');
  });

  test('no runs in any period: an empty state, no table', () => {
    render(
      <FactoryOutcomeSeriesTable
        data={{ period: 'month', periods: [{ ...SERIES.periods[1]! }] }}
        period="month"
        onPeriodChange={() => {}}
      />,
    );
    expect(screen.getByTestId('factory-outcome-series-none')).toBeInTheDocument();
    expect(screen.queryByTestId('factory-outcome-series-table')).toBeNull();
  });
});

describe('FactoryOutcomeBreakdownTable period picker', () => {
  test('choosing Month asks for the current month', () => {
    const onSelectionChange = vi.fn();
    const now = Date.parse('2026-12-17T10:00:00.000Z');
    render(
      <FactoryOutcomeBreakdownTable
        data={{ windowDays: 30, totalRuns: 0, groups: [] }}
        selection={{ windowDays: 30 }}
        onSelectionChange={onSelectionChange}
        now={now}
      />,
    );
    fireEvent.click(screen.getByTestId('factory-outcomes-window-month'));
    expect(onSelectionChange).toHaveBeenCalledWith({
      period: 'month',
      start: '2026-12-01T00:00:00.000Z',
    });
  });

  test('a period selection shows its picker', () => {
    render(
      <FactoryOutcomeBreakdownTable
        data={{ windowDays: null, totalRuns: 0, groups: [] }}
        selection={{ period: 'week', start: '2026-12-14T00:00:00.000Z' }}
        onSelectionChange={() => {}}
        now={Date.parse('2026-12-17T10:00:00.000Z')}
      />,
    );
    expect(screen.getByTestId('factory-outcomes-period-select')).toBeInTheDocument();
  });
});
