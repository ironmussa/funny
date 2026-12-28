// The check of `.funny/automations/failing-e2e.yaml`: the browser tests that failed in
// the last night's run of all of them, one line of JSON each.
//
//   bun scripts/failing-e2e.ts
//
// Two kinds of finding:
//   failing-e2e:<file>:<test>   failed in the last run, and again when it was repeated
//   flaky-e2e:<file>:<test>     did not always pass in two or more of the last runs
//
// `.github/workflows/e2e-nightly.yml` runs them on GitHub's machines, in parts, so
// nothing starts here.
// Fails without access to GitHub, when there is no recent run, and when the app did not
// start in it or stopped halfway: then tests fail and none of them is the problem.

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { dayOf, daysAgo } from './lib/abbacchio-query';
import { downloadArtifacts, readEach, repoText } from './lib/github-read';
import { publicText } from './lib/public-text';

const WORKFLOW = 'e2e-nightly.yml';
/** Each part uploads its report under this name and its number. */
const ARTIFACTS = 'e2e-report-*';
const RUNS = 3;
const MAX_AGE_DAYS = 3;
const MIN_FLAKY_RUNS = 2;
/** What a test says when nothing answers at the app's address. */
const APP_IS_GONE = /ECONNREFUSED|ERR_CONNECTION_REFUSED/;

interface Spec {
  title: string;
  file: string;
  line: number;
  tests: { status: string; results: { error?: { message?: string } }[] }[];
}

interface Suite {
  title: string;
  specs?: Spec[];
  suites?: Suite[];
}

/** The part this script reads of Playwright's JSON report. */
export interface Report {
  config: { shard: { total: number } | null };
  suites: Suite[];
  stats: { expected: number };
}

export interface Outcome {
  test: string;
  line: number;
  status: 'failed' | 'flaky';
  error: string;
}

/** The tests of a report that failed, or that passed only when they were repeated. */
export function troubleIn({ suites }: Pick<Report, 'suites'>): Outcome[] {
  const inSuite = (suite: Suite, groups: readonly string[]): Outcome[] => [
    ...(suite.specs ?? []).flatMap((spec) => {
      const statuses = spec.tests.map(({ status }) => status);
      const isFailed = statuses.includes('unexpected');
      if (!isFailed && !statuses.includes('flaky')) return [];
      const errors = spec.tests.flatMap(({ results }) => results.map(({ error }) => error));
      const message = errors.find((error) => error?.message)?.message ?? '';
      return {
        test: `${spec.file}:${[...groups, spec.title].join(' > ')}`,
        line: spec.line,
        status: isFailed ? ('failed' as const) : ('flaky' as const),
        error: publicText(message),
      };
    }),
    ...(suite.suites ?? []).flatMap((child) => inSuite(child, [...groups, child.title])),
  ];
  // The first level is the file, which the spec names too.
  return suites.flatMap((file) => inSuite(file, []));
}

/** What each attempt of each test said: a repeated test can fail for another reason. */
const errorsIn = (suites: readonly Suite[]): string[] =>
  suites.flatMap(({ specs = [], suites: children = [] }) => [
    ...specs.flatMap(({ tests }) =>
      tests.flatMap(({ results }) => results.map(({ error }) => error?.message ?? '')),
    ),
    ...errorsIn(children),
  ]);

/** The findings for the last runs, the newest first; `day` is when each one ran. */
export function e2eFindings(runs: readonly { day: string; trouble: readonly Outcome[] }[]) {
  const [last] = runs;
  const failing = (last?.trouble ?? []).filter(({ status }) => status === 'failed');
  const isFailing = new Set(failing.map(({ test }) => test));
  const all = runs.flatMap(({ trouble }) => trouble);
  const flaky = [...Map.groupBy(all, ({ test }) => test)].flatMap(([test, outcomes]) =>
    !isFailing.has(test) && outcomes.length >= MIN_FLAKY_RUNS ? outcomes.slice(0, 1) : [],
  );
  const finding = (kind: string, { test, line, error }: Outcome) => {
    const days = runs.flatMap(({ day, trouble }) =>
      trouble.some((outcome) => outcome.test === test) ? [day] : [],
    );
    return JSON.stringify({ id: `${kind}-e2e:${test}`, line, error, days, ofRuns: runs.length });
  };
  return [
    ...failing.map((outcome) => finding('failing', outcome)),
    ...flaky.map((outcome) => finding('flaky', outcome)),
  ].sort();
}

/**
 * The parts of a run as one, or null when they say nothing of the tests: a part is
 * missing, nothing passed in one, or the app stopped while they ran.
 */
export function wholeRun(parts: readonly Report[]): Pick<Report, 'suites'> | null {
  const total = parts[0]?.config.shard?.total ?? 1;
  const isWhole = parts.length === total && parts.every(({ stats }) => stats.expected > 0);
  if (!isWhole) return null;
  const run = { suites: parts.flatMap(({ suites }) => suites) };
  return errorsIn(run.suites).some((error) => APP_IS_GONE.test(error)) ? null : run;
}

async function reportsOf(runId: number): Promise<Report[]> {
  const folder = mkdtempSync(join(tmpdir(), 'funny-e2e-'));
  try {
    await downloadArtifacts(runId, ARTIFACTS, folder);
    return readdirSync(folder).map((name) =>
      JSON.parse(readFileSync(join(folder, name, 'e2e-report.json'), 'utf8')),
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  // A run started by hand on another branch says nothing of master.
  const query = `branch=master&status=completed&per_page=${RUNS}`;
  const path = `actions/workflows/${WORKFLOW}/runs?${query}`;
  const { workflow_runs: runs }: { workflow_runs: { id: number; created_at: string }[] } =
    JSON.parse(await repoText(path));
  if (Date.parse(runs[0]?.created_at ?? '1970-01-01') < daysAgo(MAX_AGE_DAYS)) {
    throw new Error(`${WORKFLOW} did not run in the last ${MAX_AGE_DAYS} days`);
  }
  const whole = (await readEach(runs, ({ id }) => reportsOf(id))).map(wholeRun);
  if (!whole[0])
    throw new Error('the last run is not whole, or the app did not start or stopped in it');
  // An older night that is not whole says nothing of a test.
  const read = runs.flatMap(({ created_at }, at) => {
    const report = whole[at];
    return report ? [{ day: dayOf(Date.parse(created_at)), trouble: troubleIn(report) }] : [];
  });
  for (const finding of e2eFindings(read)) console.log(finding);
}
