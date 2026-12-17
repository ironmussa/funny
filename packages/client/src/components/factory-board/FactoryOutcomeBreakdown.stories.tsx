import type { FactoryOutcomesResponse } from '@funny/shared/contracts/factory-outcomes';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';

import { FactoryOutcomeBreakdownTable } from '@/components/factory-board/FactoryOutcomeBreakdown';

const meta = {
  title: 'Factory/FactoryOutcomeBreakdown',
  component: FactoryOutcomeBreakdownTable,
} satisfies Meta<typeof FactoryOutcomeBreakdownTable>;

export default meta;
type Story = StoryObj<typeof meta>;

const TWO_MODELS_DATA: FactoryOutcomesResponse = {
  windowDays: 30,
  totalRuns: 20,
  groups: [
    {
      step: 'implement',
      provider: 'claude',
      model: 'sonnet',
      flowSource: 'repository',
      flowVersion: 'aaaa1111bbbb2222cccc3333dddd4444eeee5555',
      runs: 12,
      firstReviewPassed: 9,
      firstReviewTotal: 12,
      firstReviewPassRate: 0.75,
      meanAgentFixes: 1.25,
      ciRedRounds: 4,
      mergedRuns: 10,
      medianStepDurationMs: 180_000,
      medianTimeToMergeMs: 900_000,
      verdicts: null,
    },
    {
      step: 'implement',
      provider: 'codex',
      model: 'gpt-5',
      flowSource: 'repository',
      flowVersion: 'aaaa1111bbbb2222cccc3333dddd4444eeee5555',
      runs: 8,
      firstReviewPassed: 7,
      firstReviewTotal: 8,
      firstReviewPassRate: 0.875,
      meanAgentFixes: 0.5,
      ciRedRounds: 1,
      mergedRuns: 7,
      medianStepDurationMs: 120_000,
      medianTimeToMergeMs: 600_000,
      verdicts: null,
    },
    {
      step: 'review',
      provider: null,
      model: null,
      flowSource: 'built-in',
      flowVersion: '0.1.0',
      runs: 5,
      firstReviewPassed: null,
      firstReviewTotal: 0,
      firstReviewPassRate: null,
      meanAgentFixes: null,
      ciRedRounds: null,
      mergedRuns: null,
      medianStepDurationMs: 45_000,
      medianTimeToMergeMs: null,
      verdicts: { pass: 4, fail: 1 },
    },
  ],
};

export const TwoModels: Story = {
  args: {
    data: TWO_MODELS_DATA,
    selection: { windowDays: 30 },
    onSelectionChange: () => {},
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getAllByTestId('factory-outcomes-row')).toHaveLength(3);
  },
};

export const EmptyWindow: Story = {
  args: {
    data: { windowDays: 7, totalRuns: 0, groups: [] },
    selection: { windowDays: 7 },
    onSelectionChange: () => {},
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByTestId('factory-outcomes-empty')).toBeInTheDocument();
  },
};

/** One group with a recorded cost, one without (openspec factory-outcomes-over-time). */
export const WithCost: Story = {
  args: {
    data: {
      ...TWO_MODELS_DATA,
      groups: TWO_MODELS_DATA.groups.map((group, index) =>
        index === 0
          ? {
              ...group,
              costTotalUsd: 18.4,
              costMeanUsd: 1.53,
              costPerMergedRunUsd: 1.84,
              withCost: 12,
            }
          : {
              ...group,
              costTotalUsd: null,
              costMeanUsd: null,
              costPerMergedRunUsd: null,
              withCost: 0,
            },
      ),
    },
    selection: { windowDays: 30 },
    onSelectionChange: () => {},
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getAllByTestId('factory-outcomes-cost')[0]).toHaveTextContent('$18.4');
  },
};
