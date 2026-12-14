import { describe, expect, test } from 'bun:test';

import type { ActionRun } from '@funny/shared';

import {
  EMPTY_ACTION_RUN_FILTERS,
  filterActionRuns,
  hasActiveActionRunFilters,
} from '@/lib/github-actions';

function run(id: number, overrides: Partial<ActionRun> = {}): ActionRun {
  return {
    id,
    name: 'CI',
    display_title: `run ${id}`,
    run_number: id,
    run_attempt: 1,
    event: 'push',
    status: 'completed',
    conclusion: 'success',
    head_branch: 'master',
    head_sha: 'abc',
    html_url: `https://github.com/o/r/actions/runs/${id}`,
    actor: null,
    pull_request_number: null,
    created_at: '2026-11-19T10:00:00Z',
    run_started_at: null,
    updated_at: '2026-11-19T10:00:00Z',
    ...overrides,
  };
}

const RUNS = [
  run(1),
  run(2, { conclusion: 'failure' }),
  run(3, { status: 'in_progress', conclusion: null }),
  run(4, { name: 'Audit', event: 'schedule', actor: { login: 'bot', avatar_url: '' } }),
];
const ids = (runs: ActionRun[]) => runs.map((r) => r.id);

describe('filterActionRuns', () => {
  test('no filter keeps every run', () => {
    expect(ids(filterActionRuns(RUNS, EMPTY_ACTION_RUN_FILTERS))).toEqual([1, 2, 3, 4]);
    expect(hasActiveActionRunFilters(EMPTY_ACTION_RUN_FILTERS)).toBe(false);
  });

  test.each([
    ['failed', [2]],
    ['success', [1, 4]],
    ['running', [3]],
  ] as const)('state %s', (status, expected) => {
    expect(ids(filterActionRuns(RUNS, { ...EMPTY_ACTION_RUN_FILTERS, status }))).toEqual([
      ...expected,
    ]);
  });

  test('workflow, trigger and person must all match; a run with no actor fails a person filter', () => {
    const f = { ...EMPTY_ACTION_RUN_FILTERS, workflows: ['Audit'], events: ['schedule'] };
    expect(ids(filterActionRuns(RUNS, f))).toEqual([4]);
    expect(ids(filterActionRuns(RUNS, { ...EMPTY_ACTION_RUN_FILTERS, actors: ['bot'] }))).toEqual([
      4,
    ]);
    expect(
      ids(
        filterActionRuns(RUNS, {
          ...EMPTY_ACTION_RUN_FILTERS,
          workflows: ['CI'],
          events: ['schedule'],
        }),
      ),
    ).toEqual([]);
    expect(hasActiveActionRunFilters(f)).toBe(true);
  });
});
