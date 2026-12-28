import { expect, test } from 'bun:test';

import { e2eFindings, type Outcome, type Report, troubleIn, wholeRun } from '../failing-e2e';

const spec = (title: string, status: string, ...messages: string[]) => ({
  ...{ title, file: 'app.spec.ts', line: 7 },
  tests: [{ status, results: [{}, ...messages.map((message) => ({ error: { message } }))] }],
});

test('the tests that failed or were repeated, by their groups', () => {
  const suites = [
    {
      title: 'app.spec.ts',
      specs: [spec('opens', 'expected')],
      suites: [
        {
          title: 'Login',
          specs: [
            spec('works', 'unexpected', 'Timeout at http://localhost:3001/a\nmore'),
            spec('waits', 'flaky'),
            spec('later', 'skipped'),
          ],
        },
      ],
    },
  ];
  expect(troubleIn({ suites })).toEqual([
    {
      ...{ test: 'app.spec.ts:Login > works', line: 7, status: 'failed' },
      error: 'Timeout at <url>',
    },
    { test: 'app.spec.ts:Login > waits', line: 7, status: 'flaky', error: '' },
  ]);
});

const outcome = (name: string, status: Outcome['status']): Outcome => ({
  ...{ test: name, status, line: 1, error: 'e' },
});

test('failing is about the last run; flaky needs two', () => {
  const found = e2eFindings([
    { day: '2026-12-28', trouble: [outcome('a', 'failed'), outcome('b', 'flaky')] },
    { day: '2026-12-27', trouble: [outcome('b', 'failed'), outcome('c', 'failed')] },
  ]);
  expect(found.map((line) => JSON.parse(line))).toEqual([
    { id: 'failing-e2e:a', line: 1, error: 'e', days: ['2026-12-28'], ofRuns: 2 },
    { id: 'flaky-e2e:b', line: 1, error: 'e', days: ['2026-12-28', '2026-12-27'], ofRuns: 2 },
  ]);
  expect(e2eFindings([{ day: '2026-12-28', trouble: [] }])).toEqual([]);
});

test('a run with a part missing, or where nothing passed in one, says nothing', () => {
  const part = (expected: number): Report => ({
    ...{ config: { shard: { total: 2 } }, stats: { expected } },
    suites: [{ title: `${expected}` }],
  });
  expect(wholeRun([part(3), part(4)])?.suites).toHaveLength(2);
  expect(wholeRun([part(3)])).toBeNull();
  expect(wholeRun([part(3), part(0)])).toBeNull();
  expect(wholeRun([])).toBeNull();
});

test('a run where the app stopped halfway says nothing', () => {
  const run = (...messages: string[]): Report => ({
    ...{ config: { shard: null }, stats: { expected: 30 } },
    suites: [{ title: 'app.spec.ts', specs: [spec('opens', 'unexpected', ...messages)] }],
  });
  expect(wholeRun([run('Test timeout of 30000ms exceeded.')])).not.toBeNull();
  expect(wholeRun([run('apiRequestContext.get: connect ECONNREFUSED ::1:5065')])).toBeNull();
  expect(wholeRun([run('page.goto: net::ERR_CONNECTION_REFUSED at <url>')])).toBeNull();
  // Only the repetition met it.
  expect(wholeRun([run('not visible', 'connect ECONNREFUSED ::1:5065')])).toBeNull();
});
