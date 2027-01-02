import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseTestProgress } from '../../packages/shared/src/test-progress';
import {
  discoverPackages,
  type Narrowing,
  planTests,
  retryableFailedFiles,
  runLabel,
  runTests,
  scopedRuns,
  selectedRuns,
  selectAffectedPackages,
  testCommand,
  timeoutScaleFor,
  workersPerSuite,
} from '../run-tests';
import { shellArgv } from '../shell';
import type { TestTelemetry } from '../test-telemetry';

let root: string;

function pkg(dir: string, name: string, deps: Record<string, string> = {}, testScript?: string) {
  mkdirSync(join(root, 'packages', dir), { recursive: true });
  writeFileSync(
    join(root, 'packages', dir, 'package.json'),
    JSON.stringify({
      name,
      dependencies: deps,
      scripts: testScript ? { test: testScript } : undefined,
    }),
  );
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'run-tests-'));
  pkg('shared', '@x/shared', {}, 'exit 0');
  pkg('core', '@x/core', { '@x/shared': 'workspace:*' }, 'exit 0');
  pkg('server', '@x/server', { '@x/core': 'workspace:*', hono: '^4' }, 'exit 0');
  pkg('client', '@x/client', { '@x/shared': 'workspace:*' }, 'exit 0');
  // No test script: never selected, but still part of the dependency graph.
  pkg('sdk', '@x/sdk', { '@x/core': 'workspace:*' });
  pkg('cli', '@x/cli', { '@x/sdk': 'workspace:*' }, 'exit 0');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('selectAffectedPackages', () => {
  const select = (files: string[]) =>
    selectAffectedPackages(files, discoverPackages(root)).map((p) => p.name);

  test('a package change selects it and every package depending on it, transitively', () => {
    expect(select(['packages/core/src/a.ts'])).toEqual(['@x/cli', '@x/core', '@x/server']);
    expect(select(['packages/shared/src/a.ts'])).toEqual([
      '@x/cli',
      '@x/client',
      '@x/core',
      '@x/server',
      '@x/shared',
    ]);
  });

  test('a leaf change selects only that package', () => {
    expect(select(['packages/client/src/a.tsx'])).toEqual(['@x/client']);
  });

  test('a package without a test script still propagates to its dependents', () => {
    expect(select(['packages/sdk/src/a.ts'])).toEqual(['@x/cli']);
  });

  test('root manifests, configs and the test runner select every package with tests', () => {
    for (const file of ['package.json', 'bun.lock', 'tsconfig.base.json', 'scripts/test-env.ts']) {
      expect(select([file])).toHaveLength(5);
    }
  });

  test('docs, CI config and unrelated files select nothing', () => {
    expect(select(['README.md', '.github/workflows/ci.yml', 'docs/guide.md'])).toEqual([]);
  });
});

describe('selectAffectedPackages with changed dependencies', () => {
  const select = (files: string[], changedDeps: Set<string> | null) =>
    selectAffectedPackages(files, discoverPackages(root), changedDeps).map((p) => p.name);

  test('a lockfile change selects the packages declaring a changed dependency', () => {
    expect(select(['bun.lock', 'package.json'], new Set(['hono']))).toEqual(['@x/server']);
  });

  test('a lockfile change touching no declared dependency selects nothing', () => {
    expect(select(['bun.lock'], new Set(['left-pad']))).toEqual([]);
  });

  test('an unattributable lockfile change selects every package with tests', () => {
    expect(select(['bun.lock'], null)).toHaveLength(5);
  });

  test('other global inputs stay global', () => {
    expect(select(['bunfig.toml'], new Set())).toHaveLength(5);
  });
});

describe('planTests', () => {
  beforeEach(() => {
    pkg('web', '@x/web', { '@x/shared': 'workspace:*', react: '^19' }, 'bun test --parallel');
    pkg('api', '@x/api', { '@x/core': 'workspace:*' }, 'bun test');
  });

  const plan = (files: string[], changedDeps?: Set<string> | null) =>
    Object.fromEntries(
      planTests(files, discoverPackages(root), changedDeps, root).map((run) => [
        run.pkg.name,
        run.testFiles ?? 'whole',
      ]),
    );

  test('without a narrower, a source change runs the affected suites whole', () => {
    expect(plan(['packages/shared/src/a.ts', 'packages/core/src/b.ts'])).toMatchObject({
      '@x/web': 'whole',
      '@x/api': 'whole',
      '@x/shared': 'whole',
    });
  });

  test('a suite input upstream selects the dependents', () => {
    expect(plan(['packages/core/package.json'])['@x/api']).toBe('whole');
  });

  test('a changed dependency runs its users and their dependents whole', () => {
    expect(plan(['bun.lock'], new Set(['react']))).toEqual({ '@x/web': 'whole' });
    expect(plan(['bun.lock'], new Set(['hono']))).toEqual({ '@x/server': 'whole' });
  });

  test('a global input runs every suite whole', () => {
    const runs = plan(['bunfig.toml']);
    expect(Object.values(runs).every((scope) => scope === 'whole')).toBe(true);
    expect(Object.keys(runs)).toHaveLength(7);
  });
});

describe('planTests with a test-impact narrower', () => {
  beforeEach(() => {
    pkg('server', '@x/server', { '@x/core': 'workspace:*' }, 'bun test --isolate');
    pkg('web', '@x/web', { '@x/shared': 'workspace:*' }, 'npm test');
    mkdirSync(join(root, 'packages/shared/src'), { recursive: true });
    writeFileSync(join(root, 'packages/shared/src/a.ts'), '');
  });

  const plan = (files: string[], narrowing: Narrowing, changedDeps?: Set<string>) => {
    const asked: string[] = [];
    const runs = planTests(files, discoverPackages(root), changedDeps, root, (p) => {
      asked.push(p.name);
      return narrowing;
    });
    return { asked, runs: Object.fromEntries(runs.map((run) => [run.pkg.name, run])) };
  };

  test('a bun test suite runs only the test files the map selects', () => {
    const { asked, runs } = plan(['packages/shared/src/a.ts'], { tests: ['./src/a.test.ts'] });
    expect(asked).toEqual(['@x/server']);
    expect(runs['@x/server'].testFiles).toEqual(['./src/a.test.ts']);
    expect(runLabel(runs['@x/server'])).toBe('@x/server (1 test files)');
    // Suites that are not `bun test` are not narrowed by the map.
    expect(asked).not.toContain('@x/web');
    expect(runs['@x/web'].testFiles).toBeUndefined();
    expect(runs['@x/shared'].testFiles).toBeUndefined();
  });

  test('a suite the map selects nothing in is dropped', () => {
    const { runs } = plan(['packages/shared/src/a.ts'], { tests: [] });
    expect(runs['@x/server']).toBeUndefined();
    expect(runs['@x/core']).toBeDefined();
  });

  test('a suite the map cannot narrow runs whole with the reason', () => {
    const { runs } = plan(['packages/shared/src/a.ts'], { whole: 'no test-impact map' });
    expect(runs['@x/server'].testFiles).toBeUndefined();
    expect(runs['@x/server'].note).toBe('no test-impact map');
  });

  test('suite inputs and changed dependencies bypass the narrower', () => {
    for (const file of [
      'packages/server/bunfig.toml',
      'packages/server/package.json',
      'packages/server/src/__tests__/setup.ts',
    ]) {
      const { asked, runs } = plan([file], { tests: [] });
      expect(asked).toEqual([]);
      expect(runs['@x/server'].testFiles).toBeUndefined();
    }
    const deps = plan(['bun.lock'], { tests: [] }, new Set(['hono']));
    expect(deps.asked).toEqual([]);
  });
});

describe('workersPerSuite', () => {
  test('splits the cores between the suites running at once', () => {
    expect(workersPerSuite(4, 20)).toBe(5);
    expect(workersPerSuite(3, 8)).toBe(2);
    expect(workersPerSuite(4, 2)).toBe(1);
  });

  test('leaves a suite running alone to bun', () => {
    expect(workersPerSuite(1, 20)).toBeUndefined();
  });
});

describe('runTests', () => {
  test('passes when every suite passes and fails when any suite fails', async () => {
    pkg('broken', '@x/broken', {}, 'exit 3');
    const all = discoverPackages(root);
    const byName = (name: string) => all.filter((p) => p.name === name);

    expect(await runTests(byName('@x/shared'), root)).toBe(0);
    expect(await runTests([...byName('@x/broken'), ...byName('@x/shared')], root)).toBe(1);
  });

  test('runs up to `concurrency` suites at once', async () => {
    const log = join(root, 'events');
    const script = `echo s >> '${log}'; sleep 0.3; echo e >> '${log}'`;
    for (const name of ['a', 'b', 'c', 'd', 'e']) pkg(`p-${name}`, `@p/${name}`, {}, script);
    const suites = discoverPackages(root).filter((p) => p.name.startsWith('@p/'));

    expect(await runTests(suites, root, 2)).toBe(0);
    let running = 0;
    let peak = 0;
    for (const event of (await Bun.file(log).text()).trim().split('\n')) {
      running += event === 's' ? 1 : -1;
      peak = Math.max(peak, running);
    }
    expect(peak).toBe(2);
  });

  test('caps a bun test --parallel suite to its share of the cores, and widens its timeout, when suites run side by side', async () => {
    // `echo` (a Bun Shell builtin, so the same on every platform) records the
    // command line the runner built from the script.
    pkg('web', '@x/web', {}, 'echo bun test --parallel --timeout 20000 > args');
    const suites = discoverPackages(root).filter((p) => ['@x/web', '@x/shared'].includes(p.name));

    expect(await runTests(suites, root, 2)).toBe(0);
    expect(await Bun.file(join(root, 'packages/web/args')).text()).toMatch(
      /^bun test --parallel=\d+ --timeout 40000\r?\n$/,
    );
  });

  test('a narrowed bun test run appends the selected files to the test script', async () => {
    // A Bun script, not `sh`: Git's sh on Windows re-parses the quotes it is given.
    pkg('server', '@x/server', {}, 'bun record.ts');
    writeFileSync(
      join(root, 'packages/server/record.ts'),
      "require('node:fs').writeFileSync('args', process.argv.slice(2).join(' ') + '\\n');\n",
    );
    const server = discoverPackages(root).find((p) => p.name === '@x/server')!;
    const code = await runTests(
      [{ pkg: server, testFiles: ['./src/a.test.ts', "./src/it's.test.ts"] }],
      root,
    );
    expect(code).toBe(0);
    expect(await Bun.file(join(root, 'packages/server/args')).text()).toBe(
      "./src/a.test.ts ./src/it's.test.ts\n",
    );
  });
});

describe('suites that run on another machine', () => {
  const events = () => Bun.file(join(root, 'events')).text();
  /** The local script of a suite, or the command that stands for its remote run. */
  const note = (what: string, code = 0) =>
    `echo ${what} >> '${join(root, 'events')}'; exit ${code}`;
  const remotely = (name: string, code: number) => (run: { pkg: { name: string } }) =>
    run.pkg.name === name ? shellArgv(note('remote', code)) : null;
  const suite = () => {
    pkg('big', '@x/big', {}, note('local'));
    return discoverPackages(root).filter((p) => p.name === '@x/big');
  };
  const run = (code: number, whenFree?: (work: () => Promise<void>) => Promise<void>) =>
    runTests(
      suite(),
      root,
      2,
      undefined,
      { trigger: 'manual', send: async () => {} },
      { remote: remotely('@x/big', code), whenFree },
    );

  test('its result is the one of the run, and this computer is never waited for', async () => {
    const whenFree = async () => {
      throw new Error('waited for a turn');
    };
    expect(await run(0, whenFree)).toBe(0);
    expect(await run(1, whenFree)).toBe(1);
    expect(await events()).toBe('remote\nremote\n');
  });

  test('a suite the other machine could not run runs here, in its turn', async () => {
    let turns = 0;
    const code = await run(75, async (work) => {
      turns++;
      await work();
    });
    expect(code).toBe(0);
    expect(turns).toBe(1);
    expect(await events()).toBe('remote\nlocal\n');
  });

  /** The suite as the progress file ends up with it, after a remote run that says its steps. */
  const machineAfter = async (code: number) => {
    const path = join(root, 'progress.json');
    const steps = ['machine', 'files', 'step-of-a-later-version', 'delete']
      .map((id) => `echo '##funny-machine ${id}'`)
      .join('; ');
    // Without being asked, a remote run says nothing about its machine.
    const script = `if [ -n "$FUNNY_TEST_MACHINE_STEPS" ]; then ${steps}; fi; exit ${code}`;
    await runTests(
      suite(),
      root,
      2,
      path,
      { trigger: 'manual', send: async () => {} },
      { remote: () => shellArgv(script) },
    );
    const parsed = parseTestProgress(await Bun.file(path).text());
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed.value.suites[0];
  };

  test('the progress file has the steps of its machine, each with its time', async () => {
    const { status, machine } = await machineAfter(0);
    expect(status).toBe('passed');
    expect(machine?.provider).toBe('InstaBox');
    expect(machine?.steps.map((step) => step.id)).toEqual(['machine', 'files', 'delete']);
    expect(machine?.steps.every((step) => step.durationMs !== undefined)).toBe(true);
    expect(machine?.unavailable).toBeUndefined();
  });

  test('and says when the machine could not run it', async () => {
    const { status, machine } = await machineAfter(75);
    expect(status).toBe('passed');
    expect(machine?.unavailable).toBe(true);
  });
});

test('the suites another machine could not run share this computer like any others', async () => {
  for (const name of ['a', 'b'])
    pkg(name, `@p/${name}`, {}, 'echo bun test --parallel --timeout 100 > args');
  const suites = discoverPackages(root).filter((p) => p.name.startsWith('@p/'));
  const code = await runTests(
    [...suites, ...discoverPackages(root).filter((p) => p.name === '@x/shared')],
    root,
    2,
    undefined,
    { trigger: 'manual', send: async () => {} },
    { remote: (run) => (run.pkg.name.startsWith('@p/') ? shellArgv('exit 75') : null) },
  );
  expect(code).toBe(0);
  for (const name of ['a', 'b'])
    expect(await Bun.file(join(root, 'packages', name, 'args')).text()).toMatch(
      /--parallel=\d+ --timeout 200/,
    );
});

describe('scopedRuns', () => {
  const runs = (scope: string[], filter?: string) =>
    scopedRuns(scope, discoverPackages(root), { filter, root }).map((run) => ({
      name: run.pkg.name,
      testFiles: run.testFiles,
      filter: run.filter,
    }));

  test('a package, by folder or by name, is its whole suite, whatever else is named in it', () => {
    const whole = [{ name: '@x/core', testFiles: undefined, filter: undefined }];
    expect(runs(['packages/core'])).toEqual(whole);
    expect(runs(['./packages/core/'])).toEqual(whole);
    expect(runs(['@x/core'])).toEqual(whole);
    expect(runs(['packages/core', 'packages/core/src/a.test.ts'])).toEqual(whole);
    expect(runs(['packages/core/src/a.test.ts', 'packages/core'])).toEqual(whole);
  });

  test('--scope said again before each path is not a path', () => {
    const argv = ['--scope', 'packages/core', '--scope', 'packages/shared'];
    const names = selectedRuns(argv, discoverPackages(root)).map((run) => run.pkg.name);
    expect(names.toSorted()).toEqual(['@x/core', '@x/shared']);
  });

  test('other paths run in their own package, or from the root', () => {
    writeFileSync(join(root, 'packages/core/a.test.ts'), '');
    expect(
      runs(['packages/core/a.test.ts', 'packages/core/pars', 'scripts/b.test.ts', 'e2e/c.spec.ts']),
    ).toEqual([
      { name: '@x/core', testFiles: ['./a.test.ts', 'pars'], filter: undefined },
      { name: 'scripts', testFiles: ['scripts/b.test.ts'], filter: undefined },
      { name: 'e2e', testFiles: ['e2e/c.spec.ts'], filter: undefined },
    ]);
  });

  test('without a scope every suite runs, with the filter', () => {
    expect(runs([], 'parses').map((run) => run.filter)).toEqual(Array(5).fill('parses'));
  });

  test('the filter reaches bun quoted, before the files', () => {
    const [core] = discoverPackages(root).filter((p) => p.name === '@x/core');
    const command = testCommand({ pkg: core, filter: "it's ok", testFiles: ['./a.test.ts'] });
    expect(command.at(-1)).toContain(`-t 'it'\\''s ok' './a.test.ts'`);
  });
});

describe('re-running failed tests alone', () => {
  /** A bun test package whose `check.test.ts` fails on its first run and passes after (flaky), or always fails. */
  function bunTestPackage(dir: string, name: string, flaky: boolean) {
    pkg(dir, name, {}, 'bun test');
    writeFileSync(
      join(root, 'packages', dir, 'check.test.ts'),
      [
        "import { expect, test } from 'bun:test';",
        "import { existsSync, writeFileSync } from 'node:fs';",
        "test('check', () => {",
        // A test's own log line, as the runtime's error-handler tests print: not an error of bun's.
        "  console.log('[error-handler] Unhandled error something broke');",
        "  const firstRun = !existsSync('ran');",
        "  writeFileSync('ran', '');",
        `  expect(firstRun && ${flaky}).toBe(false);`,
        `  expect(${!flaky}).toBe(false);`,
        '});',
        '',
      ].join('\n'),
    );
    return discoverPackages(root).filter((p) => p.name === name);
  }

  test('a file that fails beside the other suites and passes alone does not fail the run', async () => {
    const suites = bunTestPackage('flaky', '@x/flaky', true);
    const sent: TestTelemetry[] = [];
    const code = await runTests(
      suites,
      root,
      1,
      undefined,
      { trigger: 'pre-push', send: async (t) => void sent.push(t) },
      { retryFailures: true },
    );
    expect(code).toBe(0);
    const flaky = sent[0].metrics.filter((m) => m.name === 'tests.file.flaky');
    expect(flaky.map((m) => m.attributes.file)).toEqual(['./check.test.ts']);
  });

  test('a file that fails alone too fails the run', async () => {
    const suites = bunTestPackage('broken', '@x/broken', false);
    const code = await runTests(
      suites,
      root,
      1,
      undefined,
      { trigger: 'pre-push', send: async () => {} },
      { retryFailures: true },
    );
    expect(code).toBe(1);
  });

  test('without retryFailures the first failure stands', async () => {
    const suites = bunTestPackage('flaky', '@x/flaky', true);
    const code = await runTests(suites, root, 1, undefined, {
      trigger: 'manual',
      send: async () => {},
    });
    expect(code).toBe(1);
  });

  test('re-runs only when every failure is in a known file and nothing failed outside a test', () => {
    const file = (name: string, failed: number) => ({
      name,
      passed: 0,
      failed,
      skipped: 0,
      tests: [],
    });
    const counts = (failed: number, files: ReturnType<typeof file>[]) => ({
      passed: 3,
      failed,
      skipped: 0,
      running: [],
      slow: [],
      failures: [],
      files,
      summarized: true,
    });
    const failed = { code: 1, testScript: 'bun test --parallel' };

    expect(
      retryableFailedFiles({
        ...failed,
        counts: counts(2, [
          file('src\\a.test.ts', 1),
          file('src/b.test.tsx', 1),
          file('c.test.ts', 0),
        ]),
      }),
    ).toEqual(['./src/a.test.ts', './src/b.test.tsx']);
    // One failure with no file: the run is not re-run.
    expect(retryableFailedFiles({ ...failed, counts: counts(2, [file('a.test.ts', 1)]) })).toEqual(
      [],
    );
    // An error outside the tests (an unhandled error, a crashed worker).
    expect(
      retryableFailedFiles({
        ...failed,
        erroredOutsideTests: true,
        counts: counts(1, [file('a.test.ts', 1)]),
      }),
    ).toEqual([]);
    // A suite that exited non-zero with no failed test (a crash, a lint).
    expect(retryableFailedFiles({ ...failed, counts: counts(0, []) })).toEqual([]);
    // Not bun test.
    expect(
      retryableFailedFiles({
        code: 101,
        testScript: 'cargo test',
        counts: counts(1, [file('a.test.ts', 1)]),
      }),
    ).toEqual([]);
  });
});

describe('runTests telemetry', () => {
  test('reports each suite with its result, its failed tests and the concurrency it ran at', async () => {
    // What `bun test` prints for a failed test, from a Bun Shell builtin.
    pkg('flaky', '@x/flaky', {}, "echo '(fail) lanes > reports conflicts [30600.64ms]'; exit 1");
    const suites = discoverPackages(root).filter((p) => ['@x/flaky', '@x/shared'].includes(p.name));
    const sent: TestTelemetry[] = [];

    const code = await runTests(suites, root, 2, undefined, {
      trigger: 'pre-push',
      send: async (telemetry) => void sent.push(telemetry),
    });

    expect(code).toBe(1);
    expect(sent).toHaveLength(1);
    const durations = sent[0].metrics.filter((m) => m.name === 'tests.suite.duration_ms');
    expect(durations.map((m) => [m.attributes.suite, m.attributes.result]).sort()).toEqual([
      ['@x/flaky', 'fail'],
      ['@x/shared', 'pass'],
    ]);
    expect(durations.every((m) => m.attributes.run_id === durations[0].attributes.run_id)).toBe(
      true,
    );
    expect(durations[0].attributes).toMatchObject({
      trigger: 'pre-push',
      concurrency: 2,
      timeout_scale: 2,
    });
    const failed = sent[0].metrics.filter((m) => m.name === 'tests.test.failed');
    expect(failed.map((m) => [m.attributes.suite, m.attributes.test])).toEqual([
      ['@x/flaky', 'lanes > reports conflicts'],
    ]);
    expect(sent[0].logs.map((l) => l.attributes.test)).toEqual(['lanes > reports conflicts']);
  });
});

describe('testCommand', () => {
  const suite = (testScript: string) => ({
    name: '@x/a',
    dir: 'packages/a',
    deps: [],
    externalDeps: [],
    hasTest: true,
    testScript,
  });

  test('runs the package script when nothing narrows or caps it', () => {
    expect(testCommand({ pkg: suite('bun test --parallel') })).toEqual(['bun', 'run', 'test']);
    expect(testCommand({ pkg: suite('bun test') }, 4)).toEqual(['bun', 'run', 'test']);
  });

  test('caps --parallel only when it has no worker count yet', () => {
    expect(testCommand({ pkg: suite('bun test --parallel --timeout 1') }, 4)).toEqual([
      process.execPath,
      'exec',
      'bun test --parallel=4 --timeout 1',
    ]);
    expect(testCommand({ pkg: suite('bun test --parallel=2') }, 4)).toEqual(['bun', 'run', 'test']);
  });

  test('scales the --timeout of a suite that shares the machine', () => {
    expect(testCommand({ pkg: suite('bun test --parallel --timeout 20000') }, 5, 4)).toEqual([
      process.execPath,
      'exec',
      'bun test --parallel=5 --timeout 80000',
    ]);
    // Alone (scale 1) the package script runs as written.
    expect(testCommand({ pkg: suite('bun test --timeout 20000') }, undefined, 1)).toEqual([
      'bun',
      'run',
      'test',
    ]);
    expect(timeoutScaleFor(4)).toBe(4);
    expect(timeoutScaleFor(1)).toBe(1);
  });

  // Regression: suites without a --timeout kept bun's 5 s limit beside three
  // other suites and timed out in the pre-push hook, a different one each push.
  test("scales bun's default limit for a suite that sets no --timeout", () => {
    expect(testCommand({ pkg: suite('bun test') }, undefined, 4)).toEqual([
      process.execPath,
      'exec',
      'bun test --timeout 20000',
    ]);
    expect(testCommand({ pkg: suite('bun test --parallel') }, 3, 2)).toEqual([
      process.execPath,
      'exec',
      'bun test --timeout 10000 --parallel=3',
    ]);
    // Only bun test is changed: another command runs as written.
    expect(testCommand({ pkg: suite('cargo test --all-targets') }, undefined, 4)).toEqual([
      'bun',
      'run',
      'test',
    ]);
  });

  test('appends narrowed test files, quoted', () => {
    expect(
      testCommand({ pkg: suite('bun test --parallel'), testFiles: ["./it's.test.ts"] }, 3),
    ).toEqual([process.execPath, 'exec', "bun test --parallel=3 './it'\\''s.test.ts'"]);
  });
});
