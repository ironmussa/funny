// Runs every package's `test` script, up to four packages at once
// (`FUNNY_TEST_CONCURRENCY` overrides it).
//
// Usage:
//   bun run test                                   # every package (CI, manual)
//   bun scripts/run-tests.ts --affected <files…>   # only packages those files can affect
//   bun scripts/run-tests.ts [--filter <name>] --scope <paths…>
//                                                  # packages, folders or test files
//
// With a key of InstaBox (INSTABOX_API_KEY), the heavy suites that run whole go to
// machines there (scripts/remote-suites.ts), all at once. The others run here, one
// test run at a time on the machine; so does a suite InstaBox could not run.
//
// With `--affected`, a `bun test` suite that has a test-impact map (CI builds
// them; `bun scripts/test-impact.ts fetch` downloads them) runs only the test
// files that executed a changed source, see scripts/test-impact.ts.
//
// The pre-push hook (scripts/pre-push.ts) selects packages the same way from
// the files a push adds, so a push that only touches one package runs only its
// suite and those of the packages depending on it. CI still runs everything.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';

import { createOutputParser, isEventLine, type SuiteCounts } from '../packages/shared/src/checks';
import { createSecretRedactor } from '../packages/shared/src/project-secrets';
import { readMachineStep } from '../packages/shared/src/test-progress';
import { MACHINE_STEPS_VAR, NOT_RUN } from './lib/instabox';
import { collectOutput } from './progress-io';
import { type RemoteCommand, remoteSuites } from './remote-suites';
import { shellArgv, withPathPrefix } from './shell';
import { testSuiteEnv } from './test-env';
import { BUN_TEST, type Narrowing, narrowPackage } from './test-impact';
import { ProgressFile } from './test-progress';
import { lowerTestPriority, withTestQueue } from './test-queue';
import { sendTestTelemetry, testTelemetry, type TestTelemetry } from './test-telemetry';

export type { Narrowing };

export interface TestPackage {
  name: string;
  /** Repo-relative, `packages/<name>`. */
  dir: string;
  /** Repo-relative dirs of the workspace packages it depends on directly. */
  deps: string[];
  /** npm names of the non-workspace packages it declares. */
  externalDeps: string[];
  hasTest: boolean;
  /** The package's `test` script, when it has one. */
  testScript?: string;
}

/** A suite to run: the whole suite, or (`bun test` only) the test files in `testFiles`. */
export interface TestRun {
  pkg: TestPackage;
  /** Package-relative `./` test files a test-impact map selected; absent runs the whole suite. */
  testFiles?: string[];
  /** Only the tests whose name matches (`bun test -t`). */
  filter?: string;
  /** Why a suite that could have been narrowed runs whole. */
  note?: string;
}

/** Narrows a `bun test` suite selected by `files` (see `narrowPackage`). */
export type Narrower = (pkg: TestPackage, files: readonly string[]) => Narrowing;

interface TestResult extends TestPackage {
  /** Ran only part of the suite (`testFiles`). */
  narrowed: boolean;
  code: number;
  durationMs: number;
  /** What the output parser counted, when the suite printed anything it knows. */
  counts?: SuiteCounts;
  /** bun reported an error outside any test (an unhandled error between tests). */
  erroredOutsideTests?: boolean;
  /** Test files that failed beside other suites and passed when re-run alone. */
  flakyFiles?: string[];
}

/**
 * bun's summary line for errors outside tests, or its heading for one. Only
 * bun's own lines: a test's log that says "Unhandled error" is not one.
 */
const BUN_ERRORS_OUTSIDE_TESTS = /^\s*[1-9]\d* errors?$|^# Unhandled error between tests/;

/**
 * The `./` test files to re-run alone for a failed bun test suite: every file
 * with a failed test, but only when they account for every failure and nothing
 * failed outside a test. Otherwise none, and the failure stands.
 */
export function retryableFailedFiles(
  result: Pick<TestResult, 'code' | 'counts' | 'erroredOutsideTests' | 'testScript'>,
): string[] {
  const { counts } = result;
  if (result.code === 0 || result.erroredOutsideTests || !counts || counts.failed === 0) return [];
  if (!BUN_TEST.test(result.testScript ?? '')) return [];
  const failing = counts.files.filter((file) => file.failed > 0 && file.name);
  if (failing.reduce((sum, file) => sum + file.failed, 0) < counts.failed) return [];
  return failing.map((file) => `./${file.name.replaceAll('\\', '/').replace(/^\.\//, '')}`);
}

/**
 * Re-runs alone the failed test files of each failed suite (`retryableFailedFiles`).
 * A suite whose files then pass failed only for the load of the suites beside
 * it: it passes, with the files kept as `flakyFiles`. One that fails again
 * failed for real.
 */
async function retryFailedAlone(
  results: TestResult[],
  runs: readonly TestRun[],
  root: string,
): Promise<void> {
  for (const [index, result] of results.entries()) {
    const files = retryableFailedFiles(result);
    if (files.length === 0) continue;
    console.log(`\n↻ ${result.name}: re-running its ${files.length} failed test file(s) alone`);
    const retry = await runPackageTests({ pkg: runs[index].pkg, testFiles: files }, root, {
      buffered: false,
    });
    if (retry.code !== 0) {
      console.log(`✗ ${result.name}: the failed tests fail alone too`);
      continue;
    }
    console.log(
      `⚠ ${result.name}: failed beside the other suites, passed alone (flaky under load): ${files.join(', ')}`,
    );
    results[index] = { ...result, code: 0, flakyFiles: files };
  }
}

/** Where a run's records go (scripts/test-telemetry.ts). */
export interface TestRunTelemetry {
  /** `pre-push` or `manual`. */
  trigger: string;
  send?: (telemetry: TestTelemetry) => Promise<void>;
}

const ROOT = join(import.meta.dir, '..');

/**
 * Files outside `packages/` whose change can alter any suite's result: root
 * manifests and configs, shared protocol fixtures, and the test runner itself.
 */
const GLOBAL_INPUT =
  /^(package\.json|bun\.lockb?|bunfig\.toml|tsconfig[^/]*\.json|\.node-version|\.nvmrc|protocol\/.*|scripts\/(run-tests|test-env|test-progress|pre-push|lockfile-changes)\.ts)$/;

/**
 * Root dependency files. When the caller has worked out which external
 * dependencies they changed (`changedDeps`), they stop being global inputs.
 */
const DEPENDENCY_INPUT = /^(package\.json|bun\.lock)$/;

/**
 * Files inside a package that can change the result of tests that never import
 * them: anything outside `src/` (manifest, bunfig/tsconfig, fixtures) and setup
 * files. A change to one runs the package's whole suite.
 */
const SUITE_INPUT = /^packages\/[^/]+\/(?!src\/)|\/setup\.[cm]?[jt]sx?$/;

/** `packages/<name>` for a repo-relative path inside a package, else null. */
function packageDirOf(file: string): string | null {
  const match = /^packages\/([^/]+)\//.exec(file);
  return match ? `packages/${match[1]}` : null;
}

/** The `package.json` fields the runner reads. */
interface PackageManifest {
  name?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

function readManifests(root: string): { dir: string; manifest: PackageManifest }[] {
  const packagesDir = join(root, 'packages');
  return readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({
      dir: `packages/${entry.name}`,
      path: join(packagesDir, entry.name, 'package.json'),
    }))
    .filter(({ path }) => existsSync(path))
    .map(({ dir, path }) => ({ dir, manifest: JSON.parse(readFileSync(path, 'utf8')) }));
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

export function discoverPackages(root = ROOT): TestPackage[] {
  const manifests = readManifests(root);
  const nameToDir = new Map<string, string>();
  for (const { dir, manifest } of manifests) {
    if (isString(manifest.name)) nameToDir.set(manifest.name, dir);
  }

  return manifests
    .map(({ dir, manifest }) => {
      const names = Object.keys({
        ...manifest.dependencies,
        ...manifest.devDependencies,
        ...manifest.optionalDependencies,
        ...manifest.peerDependencies,
      });
      const testScript = manifest.scripts?.test;
      return {
        name: manifest.name ?? dir,
        dir,
        hasTest: Boolean(testScript),
        testScript: testScript || undefined,
        deps: names.map((name) => nameToDir.get(name)).filter((d): d is string => Boolean(d)),
        externalDeps: names.filter((name) => !nameToDir.has(name)),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Whether `start` is, or depends on (transitively), one of `targets`. */
function reaches(start: string, targets: Set<string>, depsOf: Map<string, string[]>): boolean {
  const seen = new Set<string>();
  const stack = [start];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    if (targets.has(dir)) return true;
    if (seen.has(dir)) continue;
    seen.add(dir);
    stack.push(...(depsOf.get(dir) ?? []));
  }
  return false;
}

/**
 * Every external dependency some workspace package declares, for
 * `changedDependencies` (a root dependency outside this set is global).
 */
export function declaredExternalDeps(packages: readonly TestPackage[]): Set<string> {
  return new Set(packages.flatMap((pkg) => pkg.externalDeps));
}

/**
 * The suites `files` can affect and how much of each to run.
 *
 * A package is affected when it contains one of the files, declares one of
 * `changedDeps`, or depends (transitively) on a package that does. A global
 * input selects every package; other files outside `packages/` (docs, CI
 * config, unrelated scripts) select none.
 *
 * `changedDeps` is the set of external dependencies a `bun.lock` / root
 * `package.json` change touches (see `lockfile-changes.ts`). Undefined keeps
 * those files global, as does null ("cannot tell").
 *
 * `narrow` can cut a `bun test` suite down to the test files a test-impact
 * map selects; a suite left with none is dropped. A suite affected through a
 * dependency change or a suite input (config, manifest, setup file), which no
 * map shows, runs whole.
 */
export function planTests(
  files: readonly string[],
  packages: readonly TestPackage[],
  changedDeps?: ReadonlySet<string> | null,
  root = ROOT,
  narrow?: Narrower,
): TestRun[] {
  const testable = packages.filter((pkg) => pkg.hasTest);
  const whole = (pkg: TestPackage): TestRun => ({ pkg });
  if (changedDeps === null) return testable.map(whole);
  const isGlobal = (file: string) =>
    GLOBAL_INPUT.test(file) && !(changedDeps && DEPENDENCY_INPUT.test(file));
  if (files.some(isGlobal)) return testable.map(whole);

  const depsOf = new Map(packages.map((pkg) => [pkg.dir, pkg.deps]));
  const packageFiles = files.filter((file) => packageDirOf(file));
  const changedDirs = new Set(packageFiles.map((file) => packageDirOf(file)!));
  // Dirs whose suites no import graph can narrow down.
  const wholeDirs = new Set(
    packageFiles.flatMap((file) => (SUITE_INPUT.test(file) ? [packageDirOf(file)!] : [])),
  );
  for (const pkg of packages) {
    if (changedDeps && pkg.externalDeps.some((name) => changedDeps.has(name))) {
      changedDirs.add(pkg.dir);
      wholeDirs.add(pkg.dir);
    }
  }

  const narrowed = (pkg: TestPackage): TestRun[] => {
    const script = pkg.testScript ?? '';
    if (reaches(pkg.dir, wholeDirs, depsOf)) return [whole(pkg)];
    if (!narrow || !BUN_TEST.test(script)) return [whole(pkg)];
    const narrowing = narrow(pkg, files);
    if ('whole' in narrowing) return [{ ...whole(pkg), note: narrowing.whole }];
    return narrowing.tests.length > 0 ? [{ pkg, testFiles: narrowing.tests }] : [];
  };
  return testable.flatMap((pkg) => (reaches(pkg.dir, changedDirs, depsOf) ? narrowed(pkg) : []));
}

/** A `Narrower` from the test-impact maps, for changes up to `heads`. */
export function impactNarrower(heads: readonly string[], root = ROOT): Narrower {
  return (pkg, files) => narrowPackage(pkg.dir, files, heads, { root });
}

/** The packages `planTests` selects (whole or narrowed). */
export function selectAffectedPackages(
  files: readonly string[],
  packages: readonly TestPackage[],
  changedDeps?: ReadonlySet<string> | null,
): TestPackage[] {
  return planTests(files, packages, changedDeps).map((run) => run.pkg);
}

const shellQuote = (arg: string) => `'${arg.replaceAll("'", `'\\''`)}'`;

/** `--parallel` without a worker count in a `bun test` script. */
const BUN_PARALLEL = /(\bbun test\b[^&|;]*?)--parallel(?![=\w-])/;

/** `--timeout <ms>` in a `bun test` script. */
const BUN_TIMEOUT = /(\bbun test\b[^&|;]*?--timeout[= ])(\d+)/;

/** A `bun test` command that sets no `--timeout`. */
const BUN_TEST_WITHOUT_TIMEOUT = /\bbun test\b(?![^&|;]*--timeout)/;

/** `bun test`'s own limit per test, which a script without `--timeout` runs with. */
const BUN_DEFAULT_TIMEOUT_MS = 5_000;

/** A script's `--timeout` multiplied by `scale`; one without it gets bun's default, scaled. */
function scaleTimeout(script: string, scale: number): string {
  if (BUN_TIMEOUT.test(script))
    return script.replace(BUN_TIMEOUT, (_m, flag, ms) => `${flag}${Number(ms) * scale}`);
  return script.replace(
    BUN_TEST_WITHOUT_TIMEOUT,
    `bun test --timeout ${BUN_DEFAULT_TIMEOUT_MS * scale}`,
  );
}

/**
 * The command for a run: the package's `test` script, narrowed to `testFiles`,
 * with a `bun test --parallel` suite capped at `maxWorkers` workers and its
 * `--timeout` (bun's 5 s default when it sets none) multiplied by `timeoutScale`.
 */
export function testCommand(run: TestRun, maxWorkers?: number, timeoutScale = 1): string[] {
  let script = run.pkg.testScript ?? '';
  const original = script;
  if (maxWorkers !== undefined && BUN_PARALLEL.test(script))
    script = script.replace(BUN_PARALLEL, `$1--parallel=${maxWorkers}`);
  if (timeoutScale > 1) script = scaleTimeout(script, timeoutScale);
  const args = [
    ...(run.filter ? ['-t', shellQuote(run.filter)] : []),
    ...(run.testFiles ?? []).map(shellQuote),
  ];
  if (args.length > 0) return shellArgv([script, ...args].join(' '));
  return script !== original ? shellArgv(script) : ['bun', 'run', 'test'];
}

/**
 * How much longer a test may take when `concurrency` suites share the machine:
 * each gets a share of the cores, and tests that spawn real processes (git,
 * a browser, a server) slow down with every suite beside them. A limit sized
 * for a suite run alone would fail them on a loaded machine (seen on Windows,
 * where process starts are slow), so it grows with the suites at once.
 */
export function timeoutScaleFor(concurrency: number): number {
  return Math.max(1, concurrency);
}

/** Suites run at once; `FUNNY_TEST_CONCURRENCY` overrides it. */
export const DEFAULT_CONCURRENCY = 4;

/**
 * Workers for each `bun test --parallel` suite when `concurrency` suites run at
 * once: an equal share of the cores. Left to bun (one per core) a suite
 * oversubscribes the machine next to the others. Undefined (bun's default)
 * when suites run one at a time.
 */
export function workersPerSuite(concurrency: number, cores = availableParallelism()) {
  return concurrency > 1 ? Math.max(1, Math.floor(cores / concurrency)) : undefined;
}

/** The limits of each suite while `atOnce` of them run on this computer. */
const sharedLimits = (atOnce: number) => ({
  maxWorkers: workersPerSuite(atOnce),
  timeoutScale: timeoutScaleFor(atOnce),
});

function concurrencyFrom(env: Record<string, string | undefined>): number {
  const value = Number(env.FUNNY_TEST_CONCURRENCY);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_CONCURRENCY;
}

/** A run's name with how much of the suite it covers. */
export function runLabel(run: TestRun): string {
  if (run.testFiles) return `${run.pkg.name} (${run.testFiles.length} test files)`;
  return run.pkg.name;
}
const label = runLabel;

/**
 * Runs one suite, handing every output line to `onLine`, with a `bun test
 * --parallel` suite's workers capped at `maxWorkers`. With `buffered`, its
 * output is collected and printed in one block when it ends, so suites running
 * side by side do not interleave; otherwise it streams through. Reporter event
 * lines are never printed.
 */
async function runPackageTests(
  run: TestRun,
  root: string,
  {
    buffered,
    onLine,
    maxWorkers,
    timeoutScale,
    remote,
  }: {
    buffered: boolean;
    onLine?: (line: string) => void;
    maxWorkers?: number;
    timeoutScale?: number;
    /** Runs the suite on another machine. */
    remote?: string[];
  },
): Promise<TestResult> {
  const { pkg } = run;
  const start = performance.now();
  const title = remote ? `${label(run)} on InstaBox` : label(run);
  console.log(buffered ? `▶ ${title}` : `\n=== ${title} ===`);

  const env = testSuiteEnv(process.env);
  // Bun Shell does not get the bin dirs `bun run` adds to PATH.
  const bins = [join(root, pkg.dir, 'node_modules', '.bin'), join(root, 'node_modules', '.bin')];
  const proc = Bun.spawn(remote ?? testCommand(run, maxWorkers, timeoutScale), {
    cwd: join(root, pkg.dir),
    env: { ...withPathPrefix(env, bins), ...(remote && { [MACHINE_STEPS_VAR]: '1' }) },
    stdout: 'pipe',
    stderr: 'pipe',
    stdin: buffered ? 'ignore' : 'inherit',
  });
  const { code, durationMs } = await collectOutput(proc, {
    title,
    buffered,
    start,
    onLine,
    hide: (line) => isEventLine(line) || readMachineStep(line) !== null,
  });
  return { ...pkg, narrowed: Boolean(run.testFiles ?? run.filter), code, durationMs };
}

function printSummary(results: readonly TestResult[]): void {
  console.log('\n=== Test summary ===');
  for (const result of results) {
    const status = result.code === 0 ? 'PASS' : `FAIL (${result.code})`;
    const seconds = (result.durationMs / 1000).toFixed(1);
    const scope =
      (result.narrowed ? ' (narrowed)' : '') +
      (result.flakyFiles ? ` (flaky: ${result.flakyFiles.join(', ')})` : '');
    console.log(`${status.padEnd(10)} ${result.name}${scope} ${seconds}s`);
  }
}

/** How `runTests` treats failures and where it runs the suites. */
export interface RunTestsOptions {
  /** Re-run failed test files alone before failing (`retryFailedAlone`); FUNNY_TEST_RETRY=off disables it. */
  retryFailures?: boolean;
  /** The suites that run on another machine; none by default. */
  remote?: RemoteCommand;
  /** Waits for this computer's turn to run suites (`withTestQueue`); runs at once by default. */
  whenFree?: (work: () => Promise<void>) => Promise<void>;
}

/** Runs `work` on each index, up to `limit` at once. */
async function eachOf(
  indices: readonly number[],
  limit: number,
  work: (index: number) => Promise<void>,
): Promise<void> {
  const queue = [...indices];
  const worker = async () => {
    for (let index = queue.shift(); index !== undefined; index = queue.shift()) await work(index);
  };
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, worker));
}

/**
 * Runs the suites, up to `concurrency` at once, and prints a summary in input
 * order; resolves to the exit code. A bare package runs its whole suite. With
 * `progressPath` (`FUNNY_TEST_PROGRESS`), live progress is written there for
 * the client's `test-progress` visualizer. What each suite did (result, failed
 * tests, concurrency) is sent to Abbacchio when `OTLP_ENDPOINT` is set.
 */
export async function runTests(
  runs: readonly (TestPackage | TestRun)[],
  root = ROOT,
  concurrency = concurrencyFrom(process.env),
  progressPath = process.env.FUNNY_TEST_PROGRESS,
  telemetry: TestRunTelemetry = { trigger: 'manual' },
  { retryFailures = false, remote, whenFree = (work) => work() }: RunTestsOptions = {},
): Promise<number> {
  const queue = runs.map((run): TestRun => ('pkg' in run ? run : { pkg: run }));
  const results: TestResult[] = new Array(queue.length);
  const remoteCommands = queue.map((run) => remote?.(run) ?? null);
  const all = [...queue.keys()];
  const away = all.filter((index) => remoteCommands[index] !== null);
  const here = all.filter((index) => remoteCommands[index] === null);
  const buffered = queue.length > 1 && (concurrency > 1 || away.length > 0);
  /** What the suites that run here share the computer by: for the largest group of them. */
  let local = sharedLimits(Math.min(concurrency, here.length || queue.length));
  const progress = progressPath
    ? new ProgressFile(
        progressPath,
        queue.map((run) => ({
          name: run.pkg.name,
          related: Boolean(run.testFiles),
        })),
        { concurrency },
      )
    : null;
  // The progress file is shown while the run goes on: the key never goes in it.
  const redact = createSecretRedactor([
    { name: 'INSTABOX_API_KEY', value: process.env.INSTABOX_API_KEY ?? '' },
  ]);
  const runSuite = async (index: number, remoteCommand?: string[]) => {
    const parse = createOutputParser();
    let counts: SuiteCounts | undefined;
    let erroredOutsideTests = false;
    progress?.start(index);
    const onLine = (line: string) => {
      const step = remoteCommand && readMachineStep(line);
      if (step) {
        progress?.machineStep(index, 'InstaBox', step);
        return;
      }
      counts = parse(redact(line));
      if (BUN_ERRORS_OUTSIDE_TESTS.test(line)) erroredOutsideTests = true;
      progress?.report(index, counts);
    };
    const result = await runPackageTests(queue[index], root, {
      buffered,
      onLine,
      ...(remoteCommand ? { remote: remoteCommand } : local),
    });
    results[index] = { ...result, counts, erroredOutsideTests };
    if (remoteCommand && result.code === NOT_RUN) {
      progress?.machineUnavailable(index);
      return;
    }
    progress?.finish(index, result.code, result.durationMs);
  };
  const runHere = (indices: readonly number[]) =>
    indices.length === 0
      ? Promise.resolve()
      : whenFree(() => eachOf(indices, concurrency, (index) => runSuite(index)));

  await Promise.all([
    runHere(here),
    // Each has a machine of its own, so they never wait for one another.
    eachOf(away, away.length, (index) => runSuite(index, remoteCommands[index] ?? undefined)),
  ]);
  const notRun = away.filter((index) => results[index].code === NOT_RUN);
  if (notRun.length > 0) {
    const names = notRun.map((index) => queue[index].pkg.name).join(', ');
    console.log(`\n⚠ InstaBox could not run ${names}: running on this computer`);
    local = sharedLimits(Math.min(concurrency, notRun.length));
    await runHere(notRun);
  }
  const failedOnes = results.some((result) => retryableFailedFiles(result).length > 0);
  if (retryFailures && failedOnes && process.env.FUNNY_TEST_RETRY !== 'off') {
    await whenFree(() => retryFailedAlone(results, queue, root));
  }
  printSummary(results);
  await (telemetry.send ?? sendTestTelemetry)(
    testTelemetry(
      {
        runId: crypto.randomUUID(),
        trigger: telemetry.trigger,
        concurrency: Math.min(concurrency, queue.length),
        workers: local.maxWorkers,
        timeoutScale: local.timeoutScale,
      },
      results.map((result) => ({
        suite: result.name,
        code: result.code,
        durationMs: result.durationMs,
        narrowed: result.narrowed,
        counts: result.counts,
        flakyFiles: result.flakyFiles,
      })),
    ),
  );

  const failed = results.filter((result) => result.code !== 0);
  progress?.close(failed.length);
  if (failed.length === 0) return 0;
  console.error(`\n${failed.length} package test suite(s) failed.`);
  return 1;
}

/** A path as the scope of a run: no `./` before it, no `/` after it. */
const scopePath = (path: string) => path.replace(/^\.\//, '').replace(/\/+$/, '');

/** Tests outside `packages/`, run from the root: the e2e specs with Playwright, the scripts' with bun. */
const rootTests = (dir: 'e2e' | 'scripts'): TestPackage => ({
  name: dir,
  dir: '.',
  deps: [],
  externalDeps: [],
  hasTest: true,
  testScript: dir === 'e2e' ? 'bunx playwright test' : 'bun test',
});

/**
 * The runs for `scope`: a package's folder or name is its whole suite, any
 * other path only what it names. Without a scope, every suite.
 */
export function scopedRuns(
  scope: readonly string[],
  packages: readonly TestPackage[],
  { filter, root = ROOT }: { filter?: string; root?: string } = {},
): TestRun[] {
  const testable = packages.filter((pkg) => pkg.hasTest);
  if (scope.length === 0) return testable.map((pkg) => ({ pkg, filter }));
  const runs = new Map<string, TestRun>();
  for (const path of scope.map(scopePath)) {
    const whole = testable.find((pkg) => pkg.dir === path || pkg.name === path);
    if (whole) {
      runs.set(whole.name, { pkg: whole, filter });
      continue;
    }
    const owner = testable.find((pkg) => path.startsWith(`${pkg.dir}/`));
    const pkg = owner ?? rootTests(path === 'e2e' || path.startsWith('e2e/') ? 'e2e' : 'scripts');
    const inside = owner ? path.slice(owner.dir.length + 1) : path;
    // bun reads `./` as a path and anything else as a part of the file's name.
    const file = existsSync(join(root, pkg.dir, inside)) ? `./${inside}` : inside;
    const run = runs.get(pkg.name) ?? { pkg, filter, testFiles: [] };
    // The whole suite already covers it.
    run.testFiles?.push(file);
    runs.set(pkg.name, run);
  }
  return [...runs.values()];
}

/** What the command line asks to run. */
export function selectedRuns(argv: string[], packages: readonly TestPackage[]): TestRun[] {
  const affected = argv.indexOf('--affected');
  if (affected !== -1) {
    const files = argv.slice(affected + 1);
    return planTests(files, packages, undefined, ROOT, impactNarrower(['HEAD']));
  }
  const [flag, name, ...rest] = argv;
  const filter = flag === '--filter' ? name : undefined;
  const [scopeFlag, ...scope] = filter === undefined ? argv : rest;
  if (scopeFlag !== undefined && scopeFlag !== '--scope') {
    throw new Error(`Unknown argument: ${scopeFlag}`);
  }
  // Said again before each path, it is not one: as a path it would run every test of the repository.
  const paths = scope.filter((path) => path !== '--scope');
  return scopedRuns(paths, packages, { filter });
}

if (import.meta.main) {
  const selected = selectedRuns(process.argv.slice(2), discoverPackages());
  if (selected.length === 0) console.log('✓ No package test suite is affected by these files');
  for (const run of selected) {
    if (run.note) console.log(`${run.pkg.name}: whole suite (${run.note})`);
  }
  lowerTestPriority();
  process.exit(
    await runTests(selected, ROOT, undefined, undefined, undefined, {
      remote: remoteSuites(),
      whenFree: withTestQueue,
    }),
  );
}
