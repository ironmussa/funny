// The check of `.funny/automations/flaky-tests.yaml`: prints one finding per
// test file that failed beside the other suites and passed when it ran again
// alone, in two or more runs. scripts/run-tests.ts decides that and
// scripts/test-telemetry.ts records it (`tests.file.flaky`).
//
//   bun scripts/flaky-tests.ts
//
// A finding is known by its `id`; the runs, the day of the last one (UTC), the
// tests and their errors are there because the agent has no network to look them up. Fails when no run was recorded.

import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { dayOf, daysAgo, queryAbbacchio } from './lib/abbacchio-query';
import { publicText } from './lib/public-text';

const WINDOW_DAYS = 14;
/** One failure under load can be the machine's fault; the second one is the test's. */
const MIN_RUNS = 2;
const MAX_TESTS = 5;

/** The attributes of a `tests.file.flaky` point, and when it was recorded. */
export interface FlakyFile {
  run_id: string;
  suite: string;
  file: string;
  /** Epoch milliseconds. */
  time: number;
}

/** The data of a "Test failed" log. */
export interface FailedTest {
  run_id: string;
  suite: string;
  test: string;
  file?: string;
  error?: string;
}

/** The path in the repository of a file named from its suite's package. */
const pathInRepo = (suite: string, file: string, folderOf: ReadonlyMap<string, string>) =>
  `${folderOf.get(suite) ?? suite}/${file.replaceAll('\\', '/').replace(/^\.\//, '')}`;

/** Whether a recorded failure is of the test file at `path` in the repository. */
function isFailureOf(
  path: string,
  { suite, file, test }: FailedTest,
  folderOf: ReadonlyMap<string, string>,
): boolean {
  if (file === undefined) return false;
  // Older records name the library's file for a failure inside one: the name
  // of the tests' group then says whose it is.
  if (file.includes('node_modules')) return test.startsWith(`${basename(path).split('.')[0]} >`);
  // bun names a file from its package (`src/a.test.ts`), a stack in full.
  return file.endsWith(`/${path}`) || pathInRepo(suite, file, folderOf) === path;
}

/** The findings for the flaky files and the failures recorded in the same runs. */
export function flakyFindings(
  flaky: readonly FlakyFile[],
  failures: readonly FailedTest[],
  folderOf: ReadonlyMap<string, string>,
): string[] {
  const byFile = new Map<string, { first: FlakyFile; runs: Set<string>; last: number }>();
  for (const record of flaky) {
    const path = pathInRepo(record.suite, record.file, folderOf);
    const known = byFile.get(path) ?? { first: record, runs: new Set<string>(), last: 0 };
    known.runs.add(record.run_id);
    known.last = Math.max(known.last, record.time);
    byFile.set(path, known);
  }
  return [...byFile]
    .filter(([, { runs }]) => runs.size >= MIN_RUNS)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, { first, runs, last }]) => {
      const tests = new Map<string, string | undefined>();
      for (const failure of failures) {
        if (failure.suite !== first.suite || !runs.has(failure.run_id)) continue;
        if (!isFailureOf(path, failure, folderOf)) continue;
        tests.set(failure.test, tests.get(failure.test) ?? failure.error);
      }
      const listed = [...tests]
        .sort(([a], [b]) => a.localeCompare(b))
        .slice(0, MAX_TESTS)
        .map(([test, error]) => ({
          test,
          error: error && publicText(error.replaceAll('\n', ' ')),
        }));
      return JSON.stringify({
        id: `flaky-test:${path}`,
        runs: runs.size,
        last: dayOf(last),
        tests: listed,
      });
    });
}

/** Where each suite is, by its package's name. */
function packageFolders(root: string): Map<string, string> {
  const folders = new Map<string, string>();
  for (const folder of readdirSync(join(root, 'packages'))) {
    try {
      const manifest = readFileSync(join(root, 'packages', folder, 'package.json'), 'utf8');
      const { name }: { name: string } = JSON.parse(manifest);
      folders.set(name, `packages/${folder}`);
    } catch {
      // Not a package: its suite, if any, keeps its name.
    }
  }
  return folders;
}

if (import.meta.main) {
  const since = daysAgo(WINDOW_DAYS);
  const [recorded] = await queryAbbacchio<{ suites: number | string }>(
    `SELECT COUNT(*) AS suites FROM metrics
     WHERE name = 'tests.suite.duration_ms' AND time_unix_nano >= ${since}000000`,
  );
  if (!Number(recorded?.suites)) throw new Error('Abbacchio holds no test run to look at');
  const flaky = await queryAbbacchio<{ attributes: string; time: number | string }>(
    `SELECT attributes, time_unix_nano / 1000000 AS time FROM metrics
     WHERE name = 'tests.file.flaky' AND time_unix_nano >= ${since}000000
     ORDER BY time_unix_nano`,
  );
  const failures = await queryAbbacchio<{ data: string }>(
    `SELECT data FROM logs
     WHERE channel = 'funny-tests' AND msg = 'Test failed' AND time >= ${since}
     ORDER BY time`,
  );
  const findings = flakyFindings(
    flaky.map((row): FlakyFile => ({ ...JSON.parse(row.attributes), time: Number(row.time) })),
    failures.map((row): FailedTest => JSON.parse(row.data)),
    packageFolders(join(import.meta.dir, '..')),
  );
  for (const finding of findings) console.log(finding);
}
