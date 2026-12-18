/**
 * Outcome breakdown table component tests (openspec
 * factory-definition-and-measurement, task 1.6): two models, unrecorded role
 * agent, window switching, and empty window.
 */
import { describe, expect, test, vi } from 'bun:test';

import type { FactoryOutcomesResponse } from '@funny/shared/contracts/factory-outcomes';
import { fireEvent, render, screen } from '@testing-library/react';

import { FactoryOutcomeBreakdownTable } from '@/components/factory-board/FactoryOutcomeBreakdown';

const TWO_MODELS: FactoryOutcomesResponse = {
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

describe('FactoryOutcomeBreakdownTable', () => {
  test('renders one row per group with figures, shortened commit SHA, and Not recorded for unrecorded roles', () => {
    const onWindowChange = vi.fn();
    render(
      <FactoryOutcomeBreakdownTable
        data={TWO_MODELS}
        selection={{ windowDays: 30 }}
        onSelectionChange={onWindowChange}
      />,
    );

    const rows = screen.getAllByTestId('factory-outcomes-row');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent('implement');
    expect(rows[0]).toHaveTextContent('claude');
    expect(rows[0]).toHaveTextContent('sonnet');
    expect(rows[0]).toHaveTextContent('aaaa111');
    expect(rows[0]).toHaveTextContent('75% (9/12)');
    expect(rows[1]).toHaveTextContent('codex');
    expect(rows[1]).toHaveTextContent('gpt-5');
    expect(rows[1]).toHaveTextContent('88% (7/8)');
    expect(rows[2]).toHaveTextContent('Not recorded');
    expect(rows[2]).toHaveTextContent('pass: 4, fail: 1');

    fireEvent.click(screen.getByTestId('factory-outcomes-window-7'));
    expect(onWindowChange).toHaveBeenCalledWith({ windowDays: 7 });
  });

  test('renders an empty state with no table when the window has no runs', () => {
    render(
      <FactoryOutcomeBreakdownTable
        data={{ windowDays: 7, totalRuns: 0, groups: [] }}
        selection={{ windowDays: 7 }}
        onSelectionChange={() => {}}
      />,
    );

    expect(screen.getByTestId('factory-outcomes-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('factory-outcomes-table')).toBeNull();
  });
});

describe('FactoryOutcomeBreakdownTable cost (openspec factory-outcomes-over-time)', () => {
  test('shows total, per run and per merged run, with the count of runs with a cost', () => {
    const [first, second] = TWO_MODELS.groups;
    render(
      <FactoryOutcomeBreakdownTable
        data={{
          ...TWO_MODELS,
          groups: [
            { ...first!, costTotalUsd: 8, costMeanUsd: 2, costPerMergedRunUsd: 4, withCost: 4 },
            {
              ...second!,
              costTotalUsd: null,
              costMeanUsd: null,
              costPerMergedRunUsd: null,
              withCost: 0,
            },
          ],
        }}
        selection={{ windowDays: 30 }}
        onSelectionChange={() => {}}
      />,
    );
    const costs = screen.getAllByTestId('factory-outcomes-cost');
    expect(costs[0]).toHaveTextContent('$8.00(4)');
    expect(screen.getAllByTestId('factory-outcomes-cost-mean')[0]).toHaveTextContent('$2.00');
    expect(screen.getAllByTestId('factory-outcomes-cost-per-merged')[0]).toHaveTextContent('$4.00');
    expect(costs[1]).toHaveTextContent('—');
    expect(screen.getAllByTestId('factory-outcomes-cost-per-merged')[1]).toHaveTextContent('—');
  });
});

describe('FactoryOutcomeBreakdownTable waits for a person (openspec factory-outcomes-over-time)', () => {
  test('shows mean waits with their run count, median wait and merges nobody acted on', () => {
    const [first, second] = TWO_MODELS.groups;
    render(
      <FactoryOutcomeBreakdownTable
        data={{
          ...TWO_MODELS,
          groups: [
            {
              ...first!,
              meanPersonWaits: 0.5,
              medianPersonWaitMs: 3_600_000,
              mergedWithoutPerson: 6,
              personWaitRuns: 12,
            },
            { ...second!, meanPersonWaits: null, mergedWithoutPerson: null, personWaitRuns: 0 },
          ],
        }}
        selection={{ windowDays: 30 }}
        onSelectionChange={() => {}}
      />,
    );
    expect(screen.getAllByTestId('factory-outcomes-person-waits')[0]).toHaveTextContent('0.5 (12)');
    expect(screen.getAllByTestId('factory-outcomes-merged-unattended')[0]).toHaveTextContent(
      '6/10',
    );
    expect(screen.getAllByTestId('factory-outcomes-person-waits')[1]).toHaveTextContent('—');
  });
});

describe('FactoryOutcomeBreakdownTable merge durability (openspec factory-outcomes-over-time)', () => {
  test('shows how many merges held over the ended watches, by signal', () => {
    const [first, second] = TWO_MODELS.groups;
    render(
      <FactoryOutcomeBreakdownTable
        data={{
          ...TWO_MODELS,
          groups: [
            {
              ...first!,
              durability: {
                watching: 2,
                held: 6,
                reverted: 0,
                reopened: 1,
                followUp: 1,
                heldShare: 0.75,
              },
            },
            second!,
          ],
        }}
        selection={{ windowDays: 30 }}
        onSelectionChange={() => {}}
      />,
    );
    const cells = screen.getAllByTestId('factory-outcomes-durability');
    expect(cells[0]).toHaveTextContent('6/8 held · 1 reopened · 1 follow-up · 2 watching');
    expect(cells[1]).toHaveTextContent('—');
  });
});

describe('FactoryOutcomeBreakdownTable scores by graded outcome (openspec factory-outcomes-over-time)', () => {
  test('shows merged and not-merged shares apart', () => {
    const [first] = TWO_MODELS.groups;
    render(
      <FactoryOutcomeBreakdownTable
        data={{
          ...TWO_MODELS,
          groups: [
            {
              ...first!,
              scores: [
                {
                  scorerName: 'fixes-issue',
                  scored: 10,
                  passed: 8,
                  passRate: 0.8,
                  notMerged: { scored: 4, passed: 1, passRate: 0.25 },
                },
              ],
            },
          ],
        }}
        selection={{ windowDays: 30 }}
        onSelectionChange={() => {}}
      />,
    );
    expect(screen.getAllByTestId('factory-outcomes-row')[0]).toHaveTextContent(
      '8/10 · not merged 1/4',
    );
  });
});
