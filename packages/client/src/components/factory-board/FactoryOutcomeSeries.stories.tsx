import type {
  FactoryOutcomeFigures,
  FactoryOutcomeSeriesResponse,
} from '@funny/shared/contracts/factory-outcomes';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';

import { FactoryOutcomeSeriesTable } from '@/components/factory-board/FactoryOutcomeSeries';

const meta = {
  title: 'Factory/FactoryOutcomeSeries',
  component: FactoryOutcomeSeriesTable,
} satisfies Meta<typeof FactoryOutcomeSeriesTable>;

export default meta;
type Story = StoryObj<typeof meta>;

const FIGURES: FactoryOutcomeFigures = {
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
      figures: { ...FIGURES, runs: 2, mergedRuns: 1, mergedWithoutPerson: 1 },
      flowVersions: ['bbbb1111bbbb2222cccc3333dddd4444eeee5555'],
      models: ['claude/opus'],
    },
  ],
};

/** A week without runs and the current, open week. */
export const EmptyAndOpenPeriods: Story = {
  args: { data: SERIES, period: 'week', onPeriodChange: () => {} },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByTestId('factory-outcome-series-empty-2026-12-07')).toBeInTheDocument();
    await expect(canvas.getByTestId('factory-outcome-series-open-2026-12-14')).toBeInTheDocument();
  },
};

export const NoRuns: Story = {
  args: {
    data: { period: 'month', periods: [SERIES.periods[1]!] },
    period: 'month',
    onPeriodChange: () => {},
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByTestId('factory-outcome-series-none')).toBeInTheDocument();
  },
};
