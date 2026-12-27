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
  [
    'spawn_agent[implement] failed: The agent thread ended failed and no cause was reported. Open the thread to see what happened, then retry the run.',
    'spawn_agent: the agent thread ended failed',
  ],
  ['spawn_agent[implement] failed: Cannot read acme/plan.md', 'spawn_agent: another cause'],
  ['Something about acme', 'run: another cause'],
  ['merge queue', 'run: merge-queue'],
  ['runner offline for the regression proof', 'run: proof-runner-offline'],
])('%s', (reason, cause) => {
  expect(causeOf(reason)).toBe(cause);
});

// Each text as `factory-action-provider/proof.ts` and `runtime/services/regression-proof.ts` write it.
const PROOF = 'regression_proof[regression-proof] failed: Regression proof failed: ';
test.each([
  [
    `${PROOF}no regression test was added, but this issue needs one.`,
    'no regression test was added',
  ],
  [`${PROOF}Tests fail on the head commit`, 'the tests fail on the head commit'],
  [
    `${PROOF}Tests passed on the head commit, then failed on run 2: they are flaky`,
    'the tests are flaky',
  ],
  [
    `${PROOF}Inconclusive: the tests failed on the base commit, but not by an assertion (Cannot find module 'acme-secret', GitHub answered 404 to GET /repos/acme/game/pulls, timed out)`,
    'inconclusive on the base commit',
  ],
  [
    `${PROOF}The tests pass on the base commit: they do not catch the bug. This was taken as a cleanup, but it changes acme/plan.md. The agent already tried to fix it.`,
    'the tests pass on the base commit',
  ],
])('a failed regression proof names its verdict: %s', (reason, verdict) => {
  expect(causeOf(reason)).toBe(`regression_proof: the regression proof failed: ${verdict}`);
});

test('a commit the agent did not change is a cause of its own, without its words', () => {
  expect(
    causeOf(
      'regression_proof[proof] failed: Regression proof not run again: the agent changed nothing after it failed, so the pull request is still at 1b1fe79. The verdict: Tests fail on the head commit. The agent said: acme timed out, GitHub answered 404 to GET /repos/acme/game/pulls',
    ),
  ).toBe('regression_proof: the agent changed nothing after the regression proof failed');
});

test('a verdict this file does not know keeps the general cause', () => {
  expect(causeOf(`${PROOF}acme broke. Tests fail on the head commit`)).toBe(
    'regression_proof: the regression proof failed',
  );
  expect(
    causeOf('merge[merge] failed: Regression proof failed: Tests fail on the head commit'),
  ).toBe('merge: the regression proof failed: the tests fail on the head commit');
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
