import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { planCheck, type CheckRequest } from '../../../services/checks/toolchain.js';

const dirs: string[] = [];

/** A project directory with the given files (objects become JSON). */
function project(files: Record<string, string | object>): string {
  const dir = mkdtempSync(join(tmpdir(), 'funny-toolchain-'));
  dirs.push(dir);
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), typeof body === 'string' ? body : JSON.stringify(body));
  }
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The plan, failing the test when there is none. */
const planned = (dir: string, request: CheckRequest) =>
  planCheck(dir, request).match(
    (plan) => plan,
    (error) => {
      throw new Error(error.message);
    },
  );

const notDetected = (dir: string, request: CheckRequest) =>
  planCheck(dir, request).match(
    () => {
      throw new Error('expected no plan');
    },
    (error) => error,
  );

const commands = (dir: string, request: CheckRequest) =>
  planned(dir, request).steps.map((step) => step.command);

describe('planCheck', () => {
  test('vitest project without a test script runs vitest with the lockfile manager', () => {
    const dir = project({
      'package.json': { devDependencies: { vitest: '4' } },
      'pnpm-lock.yaml': '',
    });
    const plan = planned(dir, { kind: 'test' });
    expect(plan).toMatchObject({ progress: 'test', vitest: true });
    expect(plan.steps).toEqual([
      { name: 'vitest', command: 'pnpm exec vitest run', tool: 'vitest' },
    ]);
  });

  test('a project script wins over the tool', () => {
    const dir = project({
      'package.json': { scripts: { typecheck: 'tsc -b' }, devDependencies: { typescript: '5' } },
      'tsconfig.json': '{}',
      'bun.lock': '',
    });
    expect(commands(dir, { kind: 'typecheck' })).toEqual(['bun run typecheck']);
  });

  test('scope or filter use the tool directly, in its own syntax', () => {
    const dir = project({
      'package.json': { scripts: { test: 'vitest run' }, devDependencies: { vitest: '4' } },
      'package-lock.json': '{}',
    });
    expect(
      commands(dir, { kind: 'test', scope: ['src/a.test.ts'], filter: 'parses dates' }),
    ).toEqual(["npx vitest run src/a.test.ts -t 'parses dates'"]);
  });

  test('scope globs reach the shell unquoted; other unsafe text stays quoted', () => {
    const dir = project({ 'package.json': {}, 'bun.lock': '' });
    expect(
      commands(dir, {
        kind: 'test',
        scope: ['src/__tests__/routes/*trpc*.test.ts', 'my dir/a.test.ts'],
        filter: 'adds*',
      }),
    ).toEqual(["bun test src/__tests__/routes/*trpc*.test.ts 'my dir/a.test.ts' -t 'adds*'"]);
  });

  test('a test script that is plain vitest still gets the reporter', () => {
    const dir = project({
      'package.json': { scripts: { test: 'vitest run' }, devDependencies: { vitest: '4' } },
    });
    expect(planned(dir, { kind: 'test' })).toMatchObject({
      vitest: true,
      steps: [{ command: 'npm run test' }],
    });
  });

  test('jest, bun and playwright projects', () => {
    expect(
      commands(project({ 'package.json': { devDependencies: { jest: '29' } } }), {
        kind: 'test',
        filter: 'adds',
      }),
    ).toEqual(['npx jest -t adds']);
    expect(
      commands(project({ 'package.json': {}, 'bun.lock': '' }), { kind: 'test', scope: ['src'] }),
    ).toEqual(['bun test src']);
    expect(
      commands(project({ 'package.json': { devDependencies: { '@playwright/test': '1' } } }), {
        kind: 'test',
        filter: 'login',
      }),
    ).toEqual(['npx playwright test --grep login']);
  });

  describe('node --test', () => {
    const nodeProject = (test: string) => project({ 'package.json': { scripts: { test } } });
    const script = 'NODE_ENV=test node --import tsx --test "tests/**/*.test.mjs"';

    test('its script runs as it is, and tells the runner what it runs', () => {
      expect(planned(nodeProject(script), { kind: 'test' }).steps).toEqual([
        { name: 'test', command: 'npm run test', tool: 'script', nodeTest: script },
      ]);
    });

    test('a scope replaces the files of the script, a filter keeps them; its options stay', () => {
      const dir = nodeProject(script);
      const command = 'NODE_ENV=test node --import tsx --test tests/a.test.mjs';
      expect(planned(dir, { kind: 'test', scope: ['tests/a.test.mjs'] }).steps).toEqual([
        { name: 'node-test', command, tool: 'node-test', nodeTest: command },
      ]);
      expect(commands(dir, { kind: 'test', filter: 'parses dates' })).toEqual([
        `NODE_ENV=test node --import tsx --test --test-name-pattern 'parses dates' "tests/**/*.test.mjs"`,
      ]);
    });

    test('an exact command: node itself, or a script that runs it, in its package', () => {
      const dir = project({
        'package.json': { scripts: { test: 'vitest run' } },
        'web/package.json': { scripts: { test: 'node --test' } },
      });
      const nodeTest = (command: string) =>
        planned(dir, { kind: 'test', command }).steps[0].nodeTest;
      expect(nodeTest('node --test a.test.mjs')).toBe('node --test a.test.mjs');
      expect(nodeTest('cd web && npm test')).toBe('node --test');
      expect(nodeTest('npm test')).toBeUndefined();
      expect(nodeTest('npm run test --prefix web')).toBeUndefined();
      expect(nodeTest('node --test a.test.mjs > out')).toBeUndefined();
    });

    test('a package of a workspace, from its script', () => {
      const dir = project({
        'package.json': {},
        'pkg/package.json': { scripts: { test: 'node --test' } },
        'pkg/a.test.mjs': '',
      });
      expect(planned(dir, { kind: 'test', scope: ['pkg/a.test.mjs'] }).steps).toMatchObject([
        { command: 'cd pkg && node --test a.test.mjs', nodeTest: 'node --test a.test.mjs' },
      ]);
    });
  });

  describe('a workspace whose root has Playwright for E2E', () => {
    const workspace = () =>
      project({
        'package.json': {
          scripts: { test: 'bun scripts/run-tests.ts' },
          devDependencies: { '@playwright/test': '1' },
        },
        'bun.lock': '',
        'e2e/login.spec.ts': "import { test } from '@playwright/test';",
        'scripts/a.test.ts': "import { test } from 'bun:test';",
        'packages/api/package.json': {
          scripts: { test: 'bun test --parallel --timeout 20000' },
        },
        'packages/api/src/a.test.ts': '',
        'packages/api/src/b.test.ts': '',
        'packages/web/package.json': { scripts: { test: 'vitest run' } },
        'packages/web/src/a.test.ts': '',
      });

    test("a package's test files run in the package, with its script's tool and flags", () => {
      const dir = workspace();
      const plan = planned(dir, {
        kind: 'test',
        scope: ['packages/api/src/a.test.ts', 'packages/api/src/b.test.ts'],
        filter: 'adds',
      });
      expect(plan.cwd).toBe(dir);
      expect(plan.steps).toEqual([
        {
          name: 'bun-test',
          command:
            'cd packages/api && bun test --parallel --timeout 20000 src/a.test.ts src/b.test.ts -t adds',
          tool: 'bun-test',
        },
      ]);
      expect(planned(dir, { kind: 'test', scope: ['packages/web/src/a.test.ts'] })).toMatchObject({
        vitest: true,
        steps: [{ command: 'cd packages/web && bunx vitest run src/a.test.ts' }],
      });
    });

    test('a glob and the package directory itself', () => {
      const dir = workspace();
      expect(commands(dir, { kind: 'test', scope: ['packages/api/src/*.test.ts'] })).toEqual([
        'cd packages/api && bun test --parallel --timeout 20000 src/*.test.ts',
      ]);
      expect(commands(dir, { kind: 'test', scope: ['packages/api'] })).toEqual([
        'cd packages/api && bun test --parallel --timeout 20000',
      ]);
    });

    test("the root's own files: E2E specs on Playwright, bun:test files on bun", () => {
      const dir = workspace();
      expect(commands(dir, { kind: 'test', scope: ['e2e/login.spec.ts'] })).toEqual([
        'bunx playwright test e2e/login.spec.ts',
      ]);
      expect(commands(dir, { kind: 'test', scope: ['scripts/a.test.ts'] })).toEqual([
        'bun test scripts/a.test.ts',
      ]);
    });

    test('a scope across packages asks for one run per package', () => {
      const error = notDetected(workspace(), {
        kind: 'test',
        scope: ['packages/api/src/a.test.ts', 'packages/web/src/a.test.ts'],
      });
      expect(error.kind).toBe('mixed-packages');
      expect(error.message).toContain('packages/api, packages/web');
    });
  });

  test('a scope across packages stays one run when the root has their tool', () => {
    const dir = project({
      'package.json': { devDependencies: { vitest: '4' } },
      'packages/a/package.json': { scripts: { test: 'vitest run' } },
      'packages/a/a.test.ts': '',
      'packages/b/package.json': { scripts: { test: 'vitest run' } },
      'packages/b/b.test.ts': '',
    });
    expect(
      commands(dir, { kind: 'test', scope: ['packages/a/a.test.ts', 'packages/b/b.test.ts'] }),
    ).toEqual(['npx vitest run packages/a/a.test.ts packages/b/b.test.ts']);
  });

  test('python, rust and go defaults', () => {
    const py = project({ 'pyproject.toml': '[tool.ruff]\n[tool.mypy]\n', 'uv.lock': '' });
    expect(commands(py, { kind: 'test', filter: 'slow' })).toEqual(['uv run pytest -k slow']);
    expect(commands(py, { kind: 'lint' })).toEqual(['uv run ruff check .']);
    expect(commands(py, { kind: 'typecheck' })).toEqual(['uv run mypy .']);
    const rust = project({ 'Cargo.toml': '[package]' });
    expect(commands(rust, { kind: 'test' })).toEqual(['cargo test']);
    expect(commands(rust, { kind: 'lint' })).toEqual(['cargo clippy']);
    expect(commands(project({ 'go.mod': 'module x' }), { kind: 'test' })).toEqual([
      'go test ./...',
    ]);
  });

  test('lint and format tools from dependencies', () => {
    const dir = project({
      'package.json': { devDependencies: { oxlint: '1', oxfmt: '1' } },
      'bun.lock': '',
    });
    expect(commands(dir, { kind: 'lint' })).toEqual(['bunx oxlint']);
    expect(commands(dir, { kind: 'format', scope: ['src/a.ts'] })).toEqual([
      'bunx oxfmt --write src/a.ts',
    ]);
  });

  test("funny's own runners write their progress file themselves", () => {
    const dir = project({
      'package.json': {
        scripts: {
          test: 'bun scripts/run-tests.ts',
          steps: 'bun scripts/run-steps.ts',
          lint: 'oxlint .',
        },
      },
      'bun.lock': '',
    });
    expect(planned(dir, { kind: 'test' })).toMatchObject({
      progressEnv: 'FUNNY_TEST_PROGRESS',
      steps: [{ command: 'bun run test' }],
    });
    expect(planned(dir, { kind: 'lint' })).toMatchObject({
      progressEnv: 'FUNNY_TASK_PROGRESS',
      steps: [{ command: 'bun run steps lint' }],
    });
    expect(planned(dir, { kind: 'verify' }).steps).toEqual([
      { name: 'verify', command: 'bun run steps verify', tool: 'script' },
    ]);
  });

  test('verify without a script runs lint, typecheck and test in one task', () => {
    const dir = project({
      'package.json': { devDependencies: { oxlint: '1', typescript: '5', vitest: '4' } },
      'tsconfig.json': '{}',
      'bun.lock': '',
    });
    const plan = planned(dir, { kind: 'verify' });
    expect(plan.progress).toBe('task');
    expect(plan.steps.map((step) => step.tool)).toEqual(['oxlint', 'tsc', 'vitest']);
    expect(plan.tscDiagnostics).toBe(true);
  });

  test('an exact command is planned as given and classified', () => {
    const dir = project({});
    expect(
      planned(dir, { kind: 'test', command: 'bunx vitest run --project client' }),
    ).toMatchObject({
      kind: 'test',
      vitest: true,
      steps: [{ command: 'bunx vitest run --project client', tool: 'vitest' }],
    });
    expect(planned(dir, { kind: 'typecheck', command: 'bunx tsc --noEmit -p .' })).toMatchObject({
      tscDiagnostics: true,
    });
    expect(
      planned(dir, { kind: 'typecheck', command: 'bunx tsc --noEmit && echo ok' }).tscDiagnostics,
    ).toBeUndefined();
    expect(planned(dir, { kind: 'build', command: 'make all' })).toMatchObject({
      kind: 'build',
      steps: [{ tool: 'unknown' }],
      unrecognised: true,
      notes: [],
    });
  });

  test('nothing detected says what was looked for', () => {
    const error = notDetected(project({ 'package.json': {} }), { kind: 'lint' });
    expect(error.kind).toBe('not-detected');
    expect(error.message).toContain('found package.json');
    expect(error.message).toContain('"command"');
  });
});

describe('planCheck with commands declared in .funny.json', () => {
  /** A project in a language funny knows nothing about. */
  const declaring = (
    checks: Record<string, string | object>,
    files: Record<string, string | object> = {},
  ) => project({ '.funny.json': { checks }, ...files });

  test('a project without any known manifest runs its declared command', () => {
    const dir = declaring({ test: 'sh test-changed.sh' });
    const plan = planned(dir, { kind: 'test' });
    expect(plan).toMatchObject({
      kind: 'test',
      progress: 'test',
      steps: [{ name: 'test', command: 'sh test-changed.sh', tool: 'declared' }],
      notes: [],
    });
    expect(plan.unrecognised).toBeUndefined();
    expect(notDetected(dir, { kind: 'lint' }).message).toContain('"checks": { "lint"');
  });

  test('it wins over the project script, and gives way to an exact command', () => {
    const dir = declaring(
      { test: 'make check' },
      { 'package.json': { scripts: { test: 'vitest run' }, devDependencies: { vitest: '4' } } },
    );
    expect(commands(dir, { kind: 'test' })).toEqual(['make check']);
    expect(commands(dir, { kind: 'test', scope: ['src/a.test.ts'] })).toEqual(['make check']);
    expect(commands(dir, { kind: 'test', command: 'npx jest' })).toEqual(['npx jest']);
  });

  test('a string takes no scope and no filter, and says so', () => {
    const dir = declaring({ test: 'make check' });
    const plan = planned(dir, { kind: 'test', scope: ['a.x'], filter: 'parses' });
    expect(plan.steps[0].command).toBe('make check');
    expect(plan.notes).toEqual([
      expect.stringContaining('takes no filter; ignored parses'),
      expect.stringContaining('takes no scope; ignored a.x'),
    ]);
  });

  test('the object form says where filter and scope go, quoted', () => {
    const dir = declaring({
      test: { command: 'zig build test', scope: '-- {}', filter: '--filter {}' },
    });
    expect(commands(dir, { kind: 'test' })).toEqual(['zig build test']);
    expect(
      commands(dir, { kind: 'test', scope: ['src/*.zig', 'b c; rm x'], filter: "it's $& ok" }),
    ).toEqual(["zig build test --filter 'it'\\''s $& ok' -- src/*.zig 'b c; rm x'"]);
    expect(planned(dir, { kind: 'test', scope: ['a'] }).notes).toEqual([]);
  });

  test("a declared run of funny's own test runner reports by itself; `queue: false` takes no place, `secrets` are its own", () => {
    const command = 'bun scripts/run-tests.ts';
    const dir = declaring({ test: { command, queue: false, secrets: ['CLOUD_KEY'] } });
    const own = planned(dir, { kind: 'test' });
    expect(planned(dir, { kind: 'test', command }).unqueued).toBe(true);
    expect(planned(dir, { kind: 'test', command: 'make check' }).unqueued).toBeUndefined();
    expect(own).toMatchObject({ progressEnv: 'FUNNY_TEST_PROGRESS', unqueued: true });
    expect(own.steps[0].secrets).toEqual(['CLOUD_KEY']);
    expect(planned(dir, { kind: 'test', command: 'make check' }).steps[0].secrets).toBeUndefined();
    const other = planned(declaring({ test: 'make check' }), { kind: 'test' });
    expect(other.progressEnv).toBeUndefined();
    expect(other.unqueued).toBeUndefined();
  });

  test('a declared tool funny knows keeps its instrumentation', () => {
    const dir = declaring({ test: 'bunx vitest run', typecheck: 'bunx tsc --noEmit' });
    expect(planned(dir, { kind: 'test' })).toMatchObject({ vitest: true });
    expect(planned(dir, { kind: 'typecheck' })).toMatchObject({ tscDiagnostics: true });
  });

  test('verify runs the declared one, else the declared and detected parts', () => {
    const own = declaring({ verify: 'make all', test: 'make check' });
    expect(commands(own, { kind: 'verify' })).toEqual(['make all']);
    const parts = declaring({ lint: 'make lint', test: 'make check' }, { 'go.mod': 'module x' });
    expect(commands(parts, { kind: 'verify' })).toEqual([
      'make lint',
      'go vet ./...',
      'make check',
    ]);
  });

  test('its exact command, variables included, is not unrecognised', () => {
    const dir = declaring({ test: 'sh t.sh', build: 'make' });
    const plan = planned(dir, { kind: 'test', command: 'JOBS=2 sh t.sh' });
    expect(plan.steps[0].command).toBe('JOBS=2 sh t.sh');
    expect(plan.unrecognised).toBeUndefined();
    expect(planned(dir, { kind: 'test', command: 'sh t.sh --all' }).unrecognised).toBe(true);
  });

  test('what is wrong with the file is said', () => {
    const typo = declaring({ tests: 'make check' }, { 'go.mod': 'module x' });
    expect(planned(typo, { kind: 'test' }).notes).toEqual([
      expect.stringContaining('checks.tests is not a kind of check'),
    ]);
    const broken = project({ '.funny.json': '{' });
    expect(notDetected(broken, { kind: 'test' }).message).toContain('.funny.json is ignored');
  });
});
