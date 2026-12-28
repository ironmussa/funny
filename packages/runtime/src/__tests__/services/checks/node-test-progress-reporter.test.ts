/**
 * The reporter in a real `node --test`: a project's fixture run through the
 * plan and the runner, as `funny_run_checks` does.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { TEST_EVENT_PREFIX } from '@funny/shared/checks';
import { parseTestProgress } from '@funny/shared/test-progress';

import progressReporter, {
  TEST_EVENT_PREFIX as REPORTER_PREFIX,
} from '../../../services/checks/node-test-progress-reporter.mjs';
import { nodeTestEnv, runCheck } from '../../../services/checks/runner.js';
import { summarizeCheckRun } from '../../../services/checks/summary.js';
import { planCheck, type CheckRequest } from '../../../services/checks/toolchain.js';

let dir: string;

beforeEach(() => {
  // A space, which a path in NODE_OPTIONS must survive.
  dir = mkdtempSync(join(tmpdir(), 'funny node-test-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A project whose `test` script is `script`, with these test files under `tests/`. */
function project(files: Record<string, string>, script = 'node --test tests/*.test.mjs'): void {
  mkdirSync(join(dir, 'tests'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: script } }));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, 'tests', name), body);
}

/** Runs the check; the suite its progress file ends with, and the agent's summary. */
async function run(request: Partial<CheckRequest> = {}) {
  const progressPath = join(dir, 'progress.json');
  const plan = planCheck(dir, { kind: 'test', ...request })._unsafeUnwrap();
  const result = await runCheck(plan, { progressPath, timeoutMs: 30_000 });
  const parsed = parseTestProgress(readFileSync(progressPath, 'utf8'));
  if (!parsed.ok) throw new Error(parsed.error);
  const summary = summarizeCheckRun(plan, result, progressPath);
  return { status: parsed.value.status, suite: parsed.value.suites[0], summary, tail: result.tail };
}

const MIXED = `import { describe, it, test } from 'node:test';
import assert from 'node:assert/strict';
test('works', () => { console.log('99 passed'); });
test('breaks', () => {
  assert.equal(1, 2);
});
test('skipped', { skip: true }, () => {});
test('todo', { todo: true }, () => { throw new Error('not yet'); });
describe('suite', () => {
  it('inside', () => {});
  describe('deep', () => { it('breaks too', () => { throw new TypeError('boom'); }); });
});
test('parent', async (t) => {
  await t.test('child one', () => {});
  await t.test('child two', () => {});
});
`;

describe('node --test progress reporter', () => {
  test('counts tests once: not their suites, nor a test that holds subtests', async () => {
    project({ 'a.test.mjs': MIXED, 'b.test.mjs': `import 'node:test';` });
    const { status, suite, summary } = await run();
    expect(status).toBe('failed');
    // works, inside, child one, child two, and b.test.mjs, a file without tests.
    expect(suite).toMatchObject({ passed: 5, failed: 2, skipped: 2 });
    expect(suite).toMatchObject({ filesTotal: 2, filesDone: 2, running: [] });
    expect(suite.failures).toEqual([
      {
        name: 'breaks',
        file: 'tests/a.test.mjs',
        line: 5,
        message: 'Expected values to be strictly equal: 1 !== 2',
      },
      { name: 'suite > deep > breaks too', file: 'tests/a.test.mjs', line: 11, message: 'boom' },
    ]);
    expect(suite.files.find((file) => file.name === 'tests/a.test.mjs')).toMatchObject({
      passed: 4,
      failed: 2,
      skipped: 2,
    });
    expect(summary).toContain('✗ tests/a.test.mjs:5 breaks — Expected values');
  });

  test('a file that crashes on load, or exits early, is a failure with its error', async () => {
    project({
      'crash.test.mjs': `import './missing.mjs';`,
      'syntax.test.mjs': `\nconst x = ;`,
      'exit.test.mjs': `import { test } from 'node:test';
test('fine', () => {});
setTimeout(() => process.exit(3), 20);`,
    });
    const { status, suite } = await run();
    expect(status).toBe('failed');
    expect(suite).toMatchObject({ passed: 1, failed: 3, filesTotal: 3, filesDone: 3 });
    const failures = Object.fromEntries(suite.failures.map((f) => [f.file, f]));
    expect(failures['tests/crash.test.mjs'].message).toContain('Cannot find module');
    expect(failures['tests/syntax.test.mjs']).toMatchObject({ line: 2 });
    expect(failures['tests/syntax.test.mjs'].message).toContain('SyntaxError');
    expect(failures['tests/exit.test.mjs'].message).toBe('the file exited with code 3');
  });

  test('an error thrown after the tests ended says so', async () => {
    project({
      'a.test.mjs': `import { test } from 'node:test';
test('late', () => { setTimeout(() => { throw new Error('too late'); }, 5); });
test('waits', () => new Promise((resolve) => setTimeout(resolve, 60)));`,
    });
    const { suite } = await run();
    expect(suite).toMatchObject({ passed: 2, failed: 1, failures: [{ name: '(whole file)' }] });
    expect(suite.failures[0].message).toContain('too late');
  });

  test("Node 18's file URLs read as paths", async () => {
    async function* events() {
      const file = pathToFileURL(join(process.cwd(), 'tests/a b.test.mjs')).href;
      yield { type: 'test:pass', data: { name: 'a', nesting: 0, file } };
    }
    const lines = await Array.fromAsync(progressReporter(events()));
    expect(lines.at(-1)).toContain('"file":"tests/a b.test.mjs"');
  });

  test('a suite whose hook or body fails is a failure of its own', async () => {
    project({
      'a.test.mjs': `import { describe } from 'node:test';
describe('broken', () => { throw new Error('in describe'); });`,
    });
    expect((await run()).suite).toMatchObject({
      passed: 0,
      failed: 1,
      failures: [{ name: 'broken', message: 'in describe' }],
    });
  });

  test("the script's own reporter keeps printing", async () => {
    project({ 'a.test.mjs': MIXED }, 'node --test --test-reporter=tap tests/*.test.mjs');
    const { suite, tail } = await run();
    expect(suite).toMatchObject({ passed: 4, failed: 2, skipped: 2 });
    expect(tail).toContain('# fail 2');
  });

  test('no node a test starts gets the reporter', async () => {
    project({
      'inner.mjs': `import { test } from 'node:test'; test('x', () => {});`,
      'a.test.mjs': `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
test('starts another run', () => {
  assert.doesNotMatch(process.env.NODE_OPTIONS ?? '', /reporter/);
  assert.equal(process.env.FUNNY_NODE_TEST_OPTIONS, undefined);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const args = ['--test', 'tests/inner.mjs'];
  const { stdout } = spawnSync(process.execPath, args, { env, encoding: 'utf8' });
  assert.match(stdout, /pass 1/);
  assert.ok(!stdout.includes('funny-test'));
});`,
    });
    const { suite } = await run();
    expect(suite.failures).toEqual([]);
    expect(suite).toMatchObject({ passed: 1, failed: 0 });
  });

  test('scope and filter narrow the run', async () => {
    project({ 'a.test.mjs': MIXED, 'crash.test.mjs': `import './missing.mjs';` });
    const { status, suite } = await run({ scope: ['tests/a.test.mjs'], filter: 'inside' });
    expect(status).toBe('passed');
    expect(suite).toMatchObject({ passed: 1, failed: 0, filesTotal: 1 });
  });

  test('an event it cannot read does not end the run', async () => {
    async function* events() {
      // A result without a name to resolve or details to read.
      yield { type: 'test:enqueue', data: { nesting: 0, file: 'file://%' } };
      yield { type: 'test:pass', data: { name: 'a', nesting: 0, details: { duration_ms: 1 } } };
    }
    const lines = await Array.fromAsync(progressReporter(events()));
    expect(REPORTER_PREFIX).toBe(TEST_EVENT_PREFIX);
    expect(lines.at(-1)).toBe(
      `${TEST_EVENT_PREFIX}{"e":"test","file":"","name":"a","state":"passed","ms":1}\n`,
    );
  });
});

describe('nodeTestEnv', () => {
  const destinations = (env: ReturnType<typeof nodeTestEnv>) =>
    env.NODE_OPTIONS.match(/--test-reporter-destination=stdout/g)?.length;

  test('gives every reporter a destination, and keeps the options already set', () => {
    const plain = nodeTestEnv('node --test', '--max-old-space-size=4096');
    expect(plain.NODE_OPTIONS).toStartWith('--max-old-space-size=4096 --test-reporter=file://');
    expect(plain.NODE_OPTIONS).toContain('--test-reporter=spec');
    expect(plain.NODE_OPTIONS).toEndWith(plain.FUNNY_NODE_TEST_OPTIONS);
    expect(destinations(plain)).toBe(2);

    const own = nodeTestEnv('node --test --test-reporter dot');
    expect(own.NODE_OPTIONS).not.toContain('spec');
    expect(destinations(own)).toBe(2);
    expect(
      destinations(
        nodeTestEnv('node --test --test-reporter=junit --test-reporter-destination=out.xml'),
      ),
    ).toBe(1);
  });
});
