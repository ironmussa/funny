// The check of `.funny/automations/slow-ci.yaml`: what a merge waits for in CI,
// and what got slower, from the runs of the merge queue on GitHub.
//
//   bun scripts/slow-ci.ts
//
// Three kinds of finding:
//   slower-ci-job:<workflow>:<job>  its usual time in the last week is well above the three weeks before
//   slow-ci-job:<workflow>:<job>    it takes many minutes, whether or not it changed
//   slow-test:<job>:<test>          a test that took long in each of the last runs
//
// GitHub's machines run one job each, so the load of a person's computer is not in
// these times. A queue's run is always complete: a pull request's may be cancelled.
// Fails without access to GitHub, or with too few runs to compare.

import { dayOf, daysAgo } from './lib/abbacchio-query';
import { readEach, repoPages, repoText } from './lib/github-read';

const RECENT_DAYS = 7;
const BEFORE_DAYS = 28;
/** Of each workflow, in each of the two periods. */
const MAX_RUNS = 15;
const MIN_RUNS = 5;

const SLOWER_RATIO = 1.25;
const SLOWER_SECONDS = 45;
const SLOW_JOB_SECONDS = 300;
const MAX_STEPS = 4;

const TEST_RUNS = 3;
const SLOW_TEST_MS = 5_000;

const TESTS_WORKFLOW = 'CI';
const TEST_JOB = /^test \(/;

interface Run {
  id: number;
  name: string;
  created_at: string;
}

interface Timed {
  name: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
}

export interface Job extends Timed {
  id: number;
  steps?: Timed[];
}

/** One finished job of a run, in the last week or before it. */
export interface TimedJob {
  workflow: string;
  isRecent: boolean;
  job: Job;
}

const secondsOf = ({ started_at, completed_at }: Timed) =>
  started_at && completed_at ? (Date.parse(completed_at) - Date.parse(started_at)) / 1000 : 0;

export function median(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/** The usual time of each step of some runs of one job. */
function stepTimes(jobs: readonly Job[]): Map<string, number> {
  const steps = jobs.flatMap((job) => job.steps ?? []);
  return new Map(
    [...Map.groupBy(steps, ({ name }) => name)].map(([name, all]) => [
      name,
      Math.round(median(all.map(secondsOf))),
    ]),
  );
}

/** The findings for the jobs: slower than before, or slow, not both. */
export function jobFindings(jobs: readonly TimedJob[]): string[] {
  return [...Map.groupBy(jobs, ({ workflow, job }) => `${workflow}:${job.name}`)]
    .flatMap(([name, all]) => {
      const recent = all.filter(({ isRecent }) => isRecent).map(({ job }) => job);
      const before = all.filter(({ isRecent }) => !isRecent).map(({ job }) => job);
      if (recent.length < MIN_RUNS) return [];
      const seconds = Math.round(median(recent.map(secondsOf)));
      const secondsBefore =
        before.length < MIN_RUNS ? null : Math.round(median(before.map(secondsOf)));
      const isSlower =
        secondsBefore !== null &&
        seconds >= secondsBefore * SLOWER_RATIO &&
        seconds - secondsBefore >= SLOWER_SECONDS;
      if (!isSlower && seconds < SLOW_JOB_SECONDS) return [];
      const now = stepTimes(recent);
      const then = stepTimes(before);
      const added = (step: string) => (now.get(step) ?? 0) - (then.get(step) ?? 0);
      const steps = [...now.keys()]
        .sort((a, b) => (isSlower ? added(b) - added(a) : (now.get(b) ?? 0) - (now.get(a) ?? 0)))
        .slice(0, MAX_STEPS)
        .map((step) => ({ step, seconds: now.get(step), secondsBefore: then.get(step) ?? null }));
      const id = `${isSlower ? 'slower' : 'slow'}-ci-job:${name}`;
      return { id, seconds, secondsBefore, steps };
    })
    .sort((a, b) => b.seconds - a.seconds || a.id.localeCompare(b.id))
    .map((finding) => JSON.stringify(finding));
}

/** The time of each test in the log of a job, by its name; bun prints `(pass) <name> [<ms>ms]`. */
export function testTimes(log: string): Map<string, number> {
  const times = new Map<string, number>();
  for (const [, name = '', ms] of log.matchAll(/\(pass\) (.+) \[([\d.]+)ms\]\r?$/gm)) {
    times.set(name, Math.max(times.get(name) ?? 0, Number(ms)));
  }
  return times;
}

/** The findings for the tests, from the logs of several runs of each job. */
export function testFindings(logs: ReadonlyMap<string, readonly string[]>): string[] {
  return [...logs]
    .flatMap(([job, texts]) => {
      const [first = new Map<string, number>(), ...others] = texts.map(testTimes);
      return [...first].map(([test, ms]) => ({
        id: `slow-test:${job}:${test}`,
        // The fastest of the runs: one slow run is GitHub's machine.
        ms: Math.round(Math.min(ms, ...others.map((times) => times.get(test) ?? 0))),
      }));
    })
    .filter(({ ms }) => ms >= SLOW_TEST_MS)
    .sort((a, b) => b.ms - a.ms || a.id.localeCompare(b.id))
    .map(({ id, ms }) => JSON.stringify({ id, fastestSeconds: Math.round(ms / 1000) }));
}

if (import.meta.main) {
  const recentSince = daysAgo(RECENT_DAYS);
  const pages = await repoPages<{ workflow_runs: Run[] }>(
    `actions/runs?event=merge_group&status=success&created=>=${dayOf(daysAgo(BEFORE_DAYS))}&per_page=100`,
  );
  const runs = pages.flatMap(({ workflow_runs }) => workflow_runs);
  const isRecent = ({ created_at }: Run) => Date.parse(created_at) >= recentSince;
  const chosen = [...Map.groupBy(runs, (run) => `${run.name} ${isRecent(run)}`).values()].flatMap(
    (all) => all.toSorted((a, b) => b.id - a.id).slice(0, MAX_RUNS),
  );
  const jobs = await readEach(chosen, async (run) => {
    const found = await repoPages<{ jobs: Job[] }>(`actions/runs/${run.id}/jobs?per_page=100`);
    return found
      .flatMap((page) => page.jobs)
      .filter(({ conclusion }) => conclusion === 'success')
      .map((job) => ({ workflow: run.name, isRecent: isRecent(run), job }));
  });
  const tests = chosen
    .flatMap((run, at) => (run.name === TESTS_WORKFLOW && isRecent(run) ? [jobs[at] ?? []] : []))
    .slice(0, TEST_RUNS)
    .flat()
    .filter(({ job }) => TEST_JOB.test(job.name));
  if (
    new Set(tests.map(({ job }) => job.name)).size * TEST_RUNS !== tests.length ||
    !tests.length
  ) {
    throw new Error(`fewer than ${TEST_RUNS} runs of the merge queue in ${RECENT_DAYS} days`);
  }
  const logs = await readEach(tests, ({ job }) => repoText(`actions/jobs/${job.id}/logs`));
  const byJob = Map.groupBy(
    tests.map(({ job }, at) => ({ name: job.name, log: logs[at] ?? '' })),
    ({ name }) => name,
  );
  const texts = new Map([...byJob].map(([name, all]) => [name, all.map(({ log }) => log)]));
  if ([...texts.values()].flat().some((log) => testTimes(log).size === 0)) {
    throw new Error('the log of a test job names no test with its time');
  }
  for (const finding of [...jobFindings(jobs.flat()), ...testFindings(texts)]) console.log(finding);
}
