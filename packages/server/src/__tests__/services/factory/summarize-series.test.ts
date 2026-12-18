/**
 * The factory's figures per calendar period (openspec factory-outcomes-over-time, D3).
 */
import { describe, expect, test } from 'bun:test';

import { EMPTY_FACTORY_RUN_METRICS } from '@funny/shared/contracts/factory';
import { lastPeriods } from '@funny/shared/contracts/factory-outcome-periods';

import { summarizeSeries, type OutcomeRun } from '../../../services/factory/outcomes/index.js';

const NOW = Date.parse('2027-01-20T12:00:00.000Z');

function run(
  id: string,
  startedAt: string,
  over: Partial<OutcomeRun> = {},
  model = 'sonnet',
): OutcomeRun {
  return {
    id,
    state: 'merged',
    startedAt,
    admittedAt: startedAt,
    completedAt: startedAt,
    flowSource: 'repository',
    flowCommit: 'c1',
    flowBuildVersion: null,
    metrics: { ...EMPTY_FACTORY_RUN_METRICS },
    reviews: [],
    triage: null,
    stepOptions: [
      {
        stepId: 'implement',
        threadId: `t-${id}`,
        provider: 'claude',
        model,
        effort: null,
        permissionMode: 'autoEdit',
        allowedTools: null,
        disallowedTools: null,
        thread: 'continue',
      },
    ],
    roleThreads: [],
    ...over,
  };
}

describe('summarizeSeries', () => {
  test('three months with an empty middle one', () => {
    const runs = [
      run('a', '2026-11-03T10:00:00.000Z'),
      run('b', '2026-11-20T10:00:00.000Z', { state: 'failed' }),
      run('c', '2027-01-05T10:00:00.000Z'),
    ];
    const series = summarizeSeries(runs, 'month', lastPeriods('month', 3, NOW), NOW);
    expect(series.periods.map((p) => p.start)).toEqual([
      '2026-11-01T00:00:00.000Z',
      '2026-12-01T00:00:00.000Z',
      '2027-01-01T00:00:00.000Z',
    ]);
    expect(series.periods[0]).toMatchObject({ empty: false, open: false });
    expect(series.periods[0]!.figures).toMatchObject({ runs: 2, mergedRuns: 1 });
    expect(series.periods[1]).toMatchObject({ empty: true, figures: null, flowVersions: [] });
    expect(series.periods[2]!.figures?.runs).toBe(1);
  });

  test('a period names both flow versions and both models that ran in it', () => {
    const runs = [
      run('a', '2026-12-03T10:00:00.000Z'),
      run('b', '2026-12-10T10:00:00.000Z', { flowCommit: 'c2' }, 'opus'),
    ];
    const [december] = summarizeSeries(runs, 'month', lastPeriods('month', 2, NOW), NOW).periods;
    expect(december!.flowVersions).toEqual(['c1', 'c2']);
    expect(december!.models).toEqual(['claude/opus', 'claude/sonnet']);
  });

  test('each cause of an open period', () => {
    const weeks = lastPeriods('week', 4, NOW);
    const runs = [
      // Two weeks ago, still waiting for a person.
      run('waiting', '2027-01-06T10:00:00.000Z', { state: 'waiting_human' }),
      // Last week, merged and still watched.
      run('watched', '2027-01-13T10:00:00.000Z'),
      // Three weeks ago, ended and no longer watched.
      run('old', '2026-12-30T10:00:00.000Z'),
    ];
    const series = summarizeSeries(runs, 'week', weeks, NOW, undefined, {
      watchingRunIds: new Set(['watched']),
    });
    expect(series.periods.map((p) => p.open)).toEqual([false, true, true, true]);
  });

  test('a run started on Sunday and merged on Tuesday counts, merged, in its start week', () => {
    const runs = [
      run('sunday', '2027-01-10T22:00:00.000Z', { completedAt: '2027-01-12T09:00:00.000Z' }),
    ];
    const series = summarizeSeries(runs, 'week', lastPeriods('week', 3, NOW), NOW);
    expect(series.periods[0]!.start).toBe('2027-01-04T00:00:00.000Z');
    expect(series.periods[0]!.figures).toMatchObject({ runs: 1, mergedRuns: 1 });
    expect(series.periods[1]!.empty).toBe(true);
  });
});

describe('summarizeSeries merge durability', () => {
  test('a period counts the results of its merged runs', () => {
    const runs = [run('a', '2027-01-05T10:00:00.000Z'), run('b', '2027-01-06T10:00:00.000Z')];
    const series = summarizeSeries(runs, 'month', lastPeriods('month', 1, NOW), NOW, undefined, {
      mergeChecks: new Map([
        ['a', { state: 'held' as const, signal: null }],
        ['b', { state: 'regressed' as const, signal: 'reverted' as const }],
      ]),
    });
    expect(series.periods[0]!.figures?.durability).toMatchObject({
      held: 1,
      reverted: 1,
      heldShare: 0.5,
    });
  });
});
