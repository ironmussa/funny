import { expect, test } from 'bun:test';

import { causeOf, failureFindings, gateFindings } from '../factory-failures';

test('a cause has no name of a repository, a branch or a commit', () => {
  const asked = (path: string) =>
    causeOf(`wait_ci[ci] failed: GitHub answered 403 to GET /repos/acme/secret-game/${path}`);
  const sha = '1b1fe793a75d2662e728a3144a610ca3f70f093e';
  expect(asked(`commits/${sha}/check-runs?per_page=100`)).toBe(
    'wait_ci: GitHub answered 403 to GET commits/<...>/check-runs',
  );
  expect(asked('git/ref/heads/secret/launch-plan')).toBe(
    'wait_ci: GitHub answered 403 to GET git/ref/heads/<...>/<...>',
  );
});

test.each([
  [
    'merge[merge] failed: Regression proof unavailable: could not start: runner unavailable: general-runner-offline',
    'merge: runner unavailable: general-runner-offline',
  ],
  [
    'spawn_agent[ci-before-retry-1] failed: The agent thread ended failed.',
    'spawn_agent: the agent thread ended failed',
  ],
  ['spawn_agent[implement] failed: Cannot read acme/plan.md', 'spawn_agent: another cause'],
  ['Something about acme', 'run: another cause'],
  ['merge queue', 'run: merge-queue'],
])('%s', (reason, cause) => {
  expect(causeOf(reason)).toBe(cause);
});

test.each(['high risk', 'needs info', 'review failed', 'waiting at gate launch: ok?', ''])(
  'waiting for a person is not a failure: %s',
  (reason) => {
    expect(causeOf(reason)).toBeUndefined();
  },
);

test('two runs with one cause are one finding', () => {
  const run = (factoryId: string, startedAt: string, reason = 'merge queue') => ({
    ...{ factoryId, startedAt, reason },
  });
  const lines = failureFindings([
    run('a', '2026-12-15T10:00:00Z'),
    run('b', '2026-12-16T10:00:00Z'),
    run('a', '2026-12-17T10:00:00Z', 'not pushed'),
  ]);
  expect(lines.map((line) => JSON.parse(line))).toEqual([
    { id: 'failed-runs:run: merge-queue', runs: 2, projects: 2, lastStarted: '2026-12-16' },
  ]);
});

test('a gate is stuck when it failed many runs, not one run many times', () => {
  const failures = (runs: number, reason: string) =>
    Array.from({ length: 10 }, (_, at) => ({
      ...{ runId: `run-${at % runs}`, factoryId: 'a', gate: 'ci', reason },
      decidedAt: '2026-12-19T10:00:00Z',
    }));
  expect(gateFindings(failures(4, 'blocked'))).toEqual([]);
  expect(gateFindings(failures(5, 'blocked')).map((line) => JSON.parse(line))).toEqual([
    { id: 'stuck-gate:ci:blocked', runs: 5, failures: 10, projects: 1, last: '2026-12-19' },
  ]);
  expect(gateFindings(failures(5, 'red: acme/plan.md'))[0]).toContain('ci:another reason');
});
