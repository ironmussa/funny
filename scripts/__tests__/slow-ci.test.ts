import { expect, test } from 'bun:test';

import { jobFindings, median, testFindings, testTimes, type TimedJob } from '../slow-ci';

const START = Date.UTC(2026, 11, 20);
const timed = (name: string, seconds: number) => ({
  ...{ name, conclusion: 'success', started_at: new Date(START).toISOString() },
  completed_at: new Date(START + seconds * 1000).toISOString(),
});
/** Five runs of one job, in the last week or before. */
const runs = (isRecent: boolean, seconds: number, steps: Record<string, number> = {}): TimedJob[] =>
  Array.from({ length: 5 }, (_, id) => ({
    ...{ workflow: 'CI', isRecent },
    job: {
      ...{ id, ...timed('build', seconds) },
      steps: Object.entries(steps).map(([name, took]) => timed(name, took)),
    },
  }));
const parsed = (lines: string[]) => lines.map((line) => JSON.parse(line));

test('the median of an even and an odd number of times', () => {
  expect([median([3, 1, 2]), median([4, 1, 2, 3]), median([])]).toEqual([2, 2.5, 0]);
});

test('a job is slower by its usual time, and says which steps added it', () => {
  const lines = jobFindings([
    ...runs(false, 100, { install: 50, test: 50 }),
    ...runs(true, 160, { install: 52, test: 108 }),
  ]);
  expect(parsed(lines)).toEqual([
    {
      id: 'slower-ci-job:CI:build',
      ...{ seconds: 160, secondsBefore: 100 },
      steps: [
        { step: 'test', seconds: 108, secondsBefore: 50 },
        { step: 'install', seconds: 52, secondsBefore: 50 },
      ],
    },
  ]);
  // One slow run, a small change, too few runs to know.
  const [first, ...others] = runs(true, 100);
  const outlier = { ...first, job: { ...first?.job, ...timed('build', 900) } } as TimedJob;
  expect(jobFindings([...runs(false, 100), outlier, ...others])).toEqual([]);
  expect(jobFindings([...runs(false, 100), ...runs(true, 144)])).toEqual([]);
  expect(jobFindings([...runs(false, 100), ...runs(true, 160).slice(1)])).toEqual([]);
});

test('a job of five minutes is slow although it did not change', () => {
  expect(parsed(jobFindings(runs(true, 300)))).toEqual([
    { id: 'slow-ci-job:CI:build', seconds: 300, secondsBefore: null, steps: [] },
  ]);
});

test('a slow test is one that was slow in every run', () => {
  const log = (always: number, once: number) =>
    `2026-12-20T10:00:00Z (pass) git > clones [${always}.25ms]\n2026-12-20T10:00:01Z (pass) once [${once}ms]\r\n(fail) x [9000ms]\n`;
  expect([...testTimes(log(5200, 10))]).toEqual([
    ['git > clones', 5200.25],
    ['once', 10],
  ]);
  const logs = [log(9000, 9000), log(6100, 10), log(7000, 10)];
  expect(parsed(testFindings(new Map([['test (core)', logs]])))).toEqual([
    { id: 'slow-test:test (core):git > clones', fastestSeconds: 6 },
  ]);
});
