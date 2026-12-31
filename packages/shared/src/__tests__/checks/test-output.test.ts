import { describe, expect, test } from 'bun:test';

import { createOutputParser, TEST_EVENT_PREFIX } from '../../checks/test-output';

/** Counts after feeding a whole output. */
const feed = (output: string) => {
  const parse = createOutputParser(() => 0);
  let counts = parse('');
  for (const line of output.split('\n')) counts = parse(line);
  return counts;
};

const ESC = String.fromCharCode(27);

describe('createOutputParser failures', () => {
  test('node --test: totals, and each listed failure with its place and message', () => {
    const counts = feed(
      [
        '✔ ok (0.7ms)',
        '✖ bad (3.1ms)',
        '⚠ later (0.2ms) # TODO',
        'ℹ tests 5',
        'ℹ suites 0',
        'ℹ pass 1',
        'ℹ fail 1',
        'ℹ cancelled 1',
        'ℹ skipped 1',
        'ℹ todo 1',
        '',
        '✖ failing tests:',
        '',
        'test at tests/a.test.mjs:3:1',
        '✖ bad (3.1ms)',
        '  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:',
        '',
        'test at tests/a.test.mjs:5:1',
        '⚠ later (0.2ms) # TODO',
        '  Error: not yet',
      ].join('\n'),
    );
    expect(counts).toMatchObject({ passed: 1, failed: 2, skipped: 2, summarized: true });
    expect(counts.failures).toEqual([
      {
        name: 'bad',
        file: 'tests/a.test.mjs',
        line: 3,
        message: 'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:',
      },
    ]);
  });

  test('after an events-only event, what the tests print is not counted', () => {
    const counts = feed(
      [
        `${TEST_EVENT_PREFIX}{"e":"events-only"}`,
        `${TEST_EVENT_PREFIX}{"e":"test","file":"a.test.mjs","name":"a","state":"passed","ms":1}`,
        ' 12 pass',
        '(fail) printed by a test',
        '  3 passed (5.1s)',
      ].join('\n'),
    );
    expect(counts).toMatchObject({ passed: 1, failed: 0, failures: [] });
  });

  test('vitest: a FAIL heading, its assertion and its location', () => {
    const counts = feed(
      [
        ` ${ESC}[31m❯${ESC}[39m packages/runtime/src/a.test.ts ${ESC}[2m(${ESC}[22m14 tests | 1 failed) 15ms`,
        `     × uses worktreePath as cwd when available 4ms`,
        '',
        '⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯',
        '',
        `${ESC}[41m${ESC}[1m FAIL ${ESC}[22m${ESC}[49m packages/runtime/src/a.test.ts ${ESC}[2m > ${ESC}[22magentCompletedQueueHandler${ESC}[2m > ${ESC}[22muses worktreePath as cwd when available`,
        `${ESC}[31m${ESC}[1mAssertionError${ESC}[22m: expected "vi.fn()" to be called with arguments`,
        '',
        ` ❯ packages/runtime/src/a.test.ts:177:28`,
        '    175|',
        '',
        '      Tests  1 failed | 13 passed (14)',
      ].join('\n'),
    );
    expect(counts).toMatchObject({ passed: 13, failed: 1, summarized: true });
    expect(counts.failures).toEqual([
      {
        name: 'agentCompletedQueueHandler > uses worktreePath as cwd when available',
        file: 'packages/runtime/src/a.test.ts',
        line: 177,
        message: 'AssertionError: expected "vi.fn()" to be called with arguments',
      },
    ]);
  });

  test('vitest reporter events carry the failure', () => {
    const parse = createOutputParser(() => 0);
    const counts = parse(
      `${TEST_EVENT_PREFIX}${JSON.stringify({
        e: 'test',
        file: 'src/a.test.ts',
        name: 'a > breaks',
        state: 'failed',
        ms: 3,
        error: { message: 'expected 1 to be 2', line: 12 },
      })}`,
    );
    expect(counts.failures).toEqual([
      { name: 'a > breaks', file: 'src/a.test.ts', line: 12, message: 'expected 1 to be 2' },
    ]);
  });

  test('bun test: the error and frame before a (fail) line belong to it', () => {
    const counts = feed(
      [
        '(pass) pipeline > starts [0.20ms]',
        'error: expect(received).toBe(expected)',
        'Expected: "a"',
        'Received: "b"',
        '      at <anonymous> (/home/u/funny/packages/runtime/src/p.test.ts:162:22)',
        '      at helper (/home/u/funny/packages/runtime/src/helper.ts:9:3)',
        '(fail) pipeline > uses commit SHA [1.00ms]',
        '',
        ' 1 pass',
        ' 1 fail',
      ].join('\n'),
    );
    expect(counts).toMatchObject({ passed: 1, failed: 1, summarized: true });
    expect(counts.failures).toEqual([
      {
        name: 'pipeline > uses commit SHA',
        file: '/home/u/funny/packages/runtime/src/p.test.ts',
        line: 162,
        message: 'expect(received).toBe(expected)',
      },
    ]);
  });

  test('jest: ● heading, message and frame, then the Tests: summary', () => {
    const counts = feed(
      [
        'FAIL src/sum.test.ts',
        '  ● math › adds',
        '',
        '    expect(received).toBe(expected) // Object.is equality',
        '',
        '      at Object.<anonymous> (src/sum.test.ts:4:15)',
        '',
        'Tests:       1 failed, 1 skipped, 10 passed, 12 total',
      ].join('\n'),
    );
    expect(counts).toMatchObject({ passed: 10, failed: 1, skipped: 1, summarized: true });
    expect(counts.failures).toEqual([
      {
        name: 'math › adds',
        file: 'src/sum.test.ts',
        line: 4,
        message: 'expect(received).toBe(expected) // Object.is equality',
      },
    ]);
  });

  test('playwright: list lines, the numbered heading and the summary', () => {
    const counts = feed(
      [
        'Running 3 tests using 3 workers',
        '  ✓  3 [chromium] › e2e/participants.spec.ts:27:7 › Participants › fills the form (3.5s)',
        '  ✓  2 [chromium] › e2e/tags.spec.ts:21:7 › Tags › adds a tag (3.8s)',
        '  ✘  1 [chromium] › e2e/tags.spec.ts:188:7 › Tags › adds a camera (13.8s)',
        '',
        '  1) [chromium] › e2e/tags.spec.ts:188:7 › Tags › adds a camera ',
        '',
        '    Error: expect(locator).toContainText(expected) failed',
        '',
        '  1 failed',
        '  2 passed (20.1s)',
      ].join('\n'),
    );
    expect(counts).toMatchObject({ passed: 2, failed: 1, summarized: true });
    expect(counts.failures).toEqual([
      {
        name: 'Tags › adds a camera',
        file: 'e2e/tags.spec.ts',
        line: 188,
        message: 'Error: expect(locator).toContainText(expected) failed',
      },
    ]);
  });

  test('pytest: traceback header, E line, location, FAILED line and summary', () => {
    const counts = feed(
      [
        'tests/test_client.py ..F.s                                              [100%]',
        '=================================== FAILURES ===================================',
        '____ TestStart.test_message_format ____',
        '',
        'self = <tests.test_client.TestStart object at 0x75cf>',
        '>       assert msg["language"] == "es"',
        "E       AssertionError: assert 'en' == 'es'",
        'E         - es',
        '',
        'tests/test_client.py:61: AssertionError',
        '=========================== short test summary info ============================',
        "FAILED tests/test_client.py::TestStart::test_message_format - AssertionError: assert 'en' == 'es'",
        '==================== 1 failed, 3 passed, 1 skipped in 1.23s ====================',
      ].join('\n'),
    );
    expect(counts).toMatchObject({ passed: 3, failed: 1, skipped: 1, summarized: true });
    expect(counts.failures).toEqual([
      {
        name: 'TestStart::test_message_format',
        file: 'tests/test_client.py',
        line: 61,
        message: "AssertionError: assert 'en' == 'es'",
      },
    ]);
  });

  test('go test: --- FAIL with its location line, ok / FAIL per package', () => {
    const counts = feed(
      [
        'ok  \tgithub.com/x/e-queue/internal/admitter\t0.012s',
        '--- FAIL: TestJoinWaitsBehindQueue (0.01s)',
        '    store_test.go:72: c skipped the line',
        'FAIL',
        'FAIL\tgithub.com/x/e-queue/internal/queue\t0.022s',
        'ok  \tgithub.com/x/e-queue/internal/tokens\t(cached)',
      ].join('\n'),
    );
    expect(counts).toMatchObject({ failed: 1, summarized: true });
    expect(counts.failures).toEqual([
      {
        name: 'TestJoinWaitsBehindQueue',
        file: 'store_test.go',
        line: 72,
        message: 'c skipped the line',
      },
    ]);
  });

  test('cargo test: FAILED line, then the panic location and message', () => {
    const counts = feed(
      [
        'test grpc::a ... ok',
        'test grpc::b ... FAILED',
        '',
        '---- grpc::b stdout ----',
        "thread 'grpc::b' panicked at src/grpc.rs:10:5:",
        'assertion `left == right` failed',
        'test result: FAILED. 1 passed; 1 failed; 0 ignored; 0 measured',
      ].join('\n'),
    );
    expect(counts).toMatchObject({ passed: 1, failed: 1, summarized: true });
    expect(counts.failures).toEqual([
      {
        name: 'grpc::b',
        file: 'src/grpc.rs',
        line: 10,
        message: 'assertion `left == right` failed',
      },
    ]);
  });

  test('a log cut before any summary is not summarized', () => {
    expect(
      feed(' ✓ src/a.test.ts (5 tests) 120ms\n ✓ src/b.test.ts (2 tests) 4ms').summarized,
    ).toBe(false);
  });
});

/** Lines as bun 1.5.0 prints them, under a checkout at `/repo/packages/core`. */
const bun = {
  header: 'src/a.test.ts:',
  timeout: (name: string) => [`(fail) ${name} [50.11ms]`, '  ^ this test timed out after 50ms.'],
  /** An error with the source above it; `stack` holds `file:line`, the throwing one first. */
  thrown: (heading: string, ...stack: string[]) => [
    "1 | import { execFileSync } from 'node:child_process';",
    '2 | export function run() { throw failure; }',
    '                                 ^',
    ...heading.split('\n'),
    ...stack.map((at) => `      at <anonymous> (/repo/packages/core/${at}:7)`),
  ],
};

describe('createOutputParser bun failures', () => {
  const failures = (...lines: string[]) => feed(lines.join('\n')).failures;

  test.each(['src/a.test.ts:', '::group::src/a.test.ts:'])(
    'a time limit is the failure of the test before it, in the file of the header %s',
    (header) => {
      expect(
        failures(
          'src/z.test.ts:',
          '(pass) z [0.20ms]',
          '',
          header,
          ...bun.timeout('waits'),
          '(fail) hook > first [50.43ms]',
          '  ^ a beforeEach/afterEach hook timed out for this test.',
          '(fail) says nothing [0.10ms]',
        ),
      ).toEqual([
        { name: 'waits', file: 'src/a.test.ts', message: 'this test timed out after 50ms.' },
        {
          name: 'hook > first',
          file: 'src/a.test.ts',
          message: 'a beforeEach/afterEach hook timed out for this test.',
        },
        { name: 'says nothing', file: 'src/a.test.ts' },
      ]);
    },
  );

  test('an error printed ahead of a test that timed out belongs to the next one', () => {
    // `bun test --parallel` prints the errors of a batch before its results.
    expect(
      failures(
        bun.header,
        ...bun.thrown('error: expect(received).toBe(expected)', 'src/a.test.ts:5'),
        ...bun.timeout('waits'),
        '(fail) compares [0.51ms]',
      ),
    ).toEqual([
      { name: 'waits', file: 'src/a.test.ts', message: 'this test timed out after 50ms.' },
      {
        name: 'compares',
        file: '/repo/packages/core/src/a.test.ts',
        line: 5,
        message: 'expect(received).toBe(expected)',
      },
    ]);
  });

  test('of several errors ahead of a time limit, none is given to a test by guess', () => {
    expect(
      failures(
        bun.header,
        ...bun.thrown('error: first', 'src/a.test.ts:5'),
        ...bun.thrown('error: second', 'src/a.test.ts:6'),
        ...bun.timeout('waits'),
        '(fail) one [0.51ms]',
      ),
    ).toEqual([
      { name: 'waits', file: 'src/a.test.ts', message: 'this test timed out after 50ms.' },
      { name: 'one', file: 'src/a.test.ts' },
    ]);
  });

  test('a time limit does not rewrite an earlier failure of the same name', () => {
    expect(
      failures(
        bun.header,
        ...bun.thrown('error: broken', 'src/git/process.ts:3'),
        '(fail) twice [0.51ms]',
        ...bun.timeout('twice'),
      ),
    ).toEqual([{ name: 'twice', file: 'src/a.test.ts', message: 'broken' }]);
  });

  test('an error thrown in a helper is in the test file, at its own line there', () => {
    expect(
      failures(
        bun.header,
        ...bun.thrown(
          'ProcessExecutionError: git failed: exit 128',
          'src/git/process.ts:331',
          'src/a.test.ts:24',
          'src/a.test.ts:90',
        ),
        '(fail) in a helper [0.77ms]',
        ...bun.thrown('RangeError: deep', 'node_modules/dep/index.js:1'),
        '(fail) in a library [0.08ms]',
      ),
    ).toEqual([
      {
        name: 'in a helper',
        file: 'src/a.test.ts',
        line: 24,
        message: 'ProcessExecutionError: git failed: exit 128',
      },
      { name: 'in a library', file: 'src/a.test.ts', message: 'RangeError: deep' },
    ]);
  });

  test('without a file header, the first frame names the file', () => {
    expect(
      failures(
        ...bun.thrown('error: broken', 'src/git/process.ts:331', 'src/a.test.ts:24'),
        '(fail) in a helper [0.77ms]',
      ),
    ).toEqual([
      {
        name: 'in a helper',
        file: '/repo/packages/core/src/git/process.ts',
        line: 331,
        message: 'broken',
      },
    ]);
  });

  test.each([
    ['TypeError: undefined is not an object', 'TypeError: undefined is not an object'],
    ['ENOENT: no such file or directory', 'ENOENT: no such file or directory'],
    ['TypeError: ', 'TypeError'],
    // The lines after the first one are the message's too: git's own words here.
    [
      "ProcessExecutionError: git failed\nerror: pathspec 'x'\nTypeError: y",
      'ProcessExecutionError: git failed',
    ],
    [`TypeError: ${'x'.repeat(400)}`, `TypeError: ${'x'.repeat(289)}`],
  ])('an error printed under its own name: %#', (heading, message) => {
    expect(
      failures(bun.header, ...bun.thrown(heading, 'src/a.test.ts:8'), '(fail) throws [0.06ms]'),
    ).toEqual([{ name: 'throws', file: '/repo/packages/core/src/a.test.ts', line: 8, message }]);
  });

  test('a named error without its source above: right before the stack or the result', () => {
    expect(
      failures(
        bun.header,
        'TypeError: replayed',
        '      at foo (/repo/packages/core/src/a.test.ts:20:2)',
        '(fail) replayed stack [0.10ms]',
        'AssertionError: expected 2 assertions, but test ended with 0 assertions',
        '(fail) counts assertions [0.23ms]',
      ),
    ).toEqual([
      {
        name: 'replayed stack',
        file: '/repo/packages/core/src/a.test.ts',
        line: 20,
        message: 'TypeError: replayed',
      },
      {
        name: 'counts assertions',
        file: 'src/a.test.ts',
        message: 'AssertionError: expected 2 assertions, but test ended with 0 assertions',
      },
    ]);
  });

  test('what a passing test logs is not the message of a later failure', () => {
    expect(
      failures(
        'src/z.test.ts:',
        ...bun.thrown('TypeError: logged by another file', 'src/z.test.ts:4'),
        '',
        bun.header,
        'TypeError: handled',
        'Warning: careful',
        '(fail) after an unlisted pass [0.10ms]',
        'TypeError: handled',
        ...bun.thrown('TypeError: logged', 'src/a.test.ts:4'),
        '(pass) logs [0.20ms]',
        '(fail) after a listed pass [0.10ms]',
        'Note: working',
        ...bun.thrown('error: real', 'src/a.test.ts:9'),
        'Note: cleaning up',
        '(fail) fails for real [0.10ms]',
      ),
    ).toEqual([
      { name: 'after an unlisted pass', file: 'src/a.test.ts' },
      { name: 'after a listed pass', file: 'src/a.test.ts' },
      {
        name: 'fails for real',
        file: '/repo/packages/core/src/a.test.ts',
        line: 9,
        message: 'real',
      },
    ]);
  });
});

describe('createOutputParser files', () => {
  test('bun test: the tests under each file header, with their durations', () => {
    const counts = feed(
      [
        'src/a.test.ts:',
        '(pass) a > adds [0.20ms]',
        '(skip) a > later',
        '',
        'src/b.test.ts:',
        'error: expect(received).toBe(expected)',
        '      at <anonymous> (/home/u/src/b.test.ts:9:3)',
        '(fail) b > breaks [1.50ms]',
        '',
        ' 1 pass',
        ' 1 skip',
        ' 1 fail',
      ].join('\n'),
    );
    expect(counts.files).toEqual([
      {
        name: 'src/a.test.ts',
        passed: 1,
        failed: 0,
        skipped: 1,
        tests: [
          { name: 'a > adds', state: 'passed', durationMs: 0.2 },
          { name: 'a > later', state: 'skipped' },
        ],
      },
      {
        name: 'src/b.test.ts',
        passed: 0,
        failed: 1,
        skipped: 0,
        tests: [{ name: 'b > breaks', state: 'failed', durationMs: 1.5 }],
      },
    ]);
  });

  test('bun test: the list it repeats at the end adds nothing to the last file', () => {
    const parse = createOutputParser();
    let counts = parse('src/a.test.ts:');
    for (const line of [
      '(fail) breaks [0.62ms]',
      '(skip) later',
      '',
      'src/z.test.ts:',
      '(pass) works [0.01ms]',
      '',
      '1 tests skipped:',
      '(skip) later',
      '',
      '1 tests failed:',
      '(fail) breaks [0.62ms]',
      '',
      ' 1 pass',
      ' 1 skip',
      ' 1 fail',
    ])
      counts = parse(line);
    expect(counts).toMatchObject({ passed: 1, failed: 1, skipped: 1 });
    expect(counts.failures).toEqual([{ name: 'breaks', file: 'src/a.test.ts' }]);
    expect(counts.files).toMatchObject([
      { name: 'src/a.test.ts', failed: 1, skipped: 1 },
      { name: 'src/z.test.ts', passed: 1, failed: 0, skipped: 0 },
    ]);
  });

  test('bun test on GitHub Actions: the file header inside its log group', () => {
    const counts = feed(
      [
        '::group::src/b.test.ts:',
        'error: expect(received).toBe(expected)',
        '(fail) b > breaks [1.50ms]',
        '::endgroup::',
        '',
        ' 0 pass',
        ' 1 fail',
      ].join('\n'),
    );
    expect(counts.files.map((file) => [file.name, file.failed])).toEqual([['src/b.test.ts', 1]]);
  });

  test('vitest: per-file counts from the default reporter, tests from its events', () => {
    const lines = feed(
      ' ✓ src/a.test.ts (5 tests | 1 skipped) 120ms\n ❯ src/b.test.ts (2 tests | 1 failed) 1.2s',
    );
    expect(lines.files).toEqual([
      {
        name: 'src/a.test.ts',
        status: 'passed',
        passed: 4,
        failed: 0,
        skipped: 1,
        durationMs: 120,
        tests: [],
      },
      {
        name: 'src/b.test.ts',
        status: 'failed',
        passed: 1,
        failed: 1,
        skipped: 0,
        durationMs: 1200,
        tests: [],
      },
    ]);

    const event = (body: Record<string, unknown>) => `${TEST_EVENT_PREFIX}${JSON.stringify(body)}`;
    const events = feed(
      [
        event({ e: 'file', file: 'src/a.test.ts' }),
        event({ e: 'test', file: 'src/a.test.ts', name: 'a > adds', state: 'passed', ms: 3 }),
        event({ e: 'file-end', file: 'src/a.test.ts', ms: 40 }),
        // The default reporter's line for the same file is not counted twice.
        ' ✓ src/a.test.ts (1 test) 40ms',
      ].join('\n'),
    );
    expect(events.files).toEqual([
      {
        name: 'src/a.test.ts',
        passed: 1,
        failed: 0,
        skipped: 0,
        durationMs: 40,
        tests: [{ name: 'a > adds', state: 'passed', durationMs: 3 }],
      },
    ]);
  });

  test('playwright, pytest, jest and go name their files or packages', () => {
    const playwright = feed('  ✓  1 [chromium] › e2e/tags.spec.ts:21:7 › Tags › adds a tag (3.8s)');
    expect(playwright.files).toMatchObject([
      {
        name: 'e2e/tags.spec.ts',
        passed: 1,
        tests: [{ name: 'Tags › adds a tag', state: 'passed' }],
      },
    ]);

    const pytest = feed('tests/test_a.py ..F  [ 60%]\ntests/test_b.py::test_x PASSED');
    expect(pytest.files).toMatchObject([
      { name: 'tests/test_a.py', passed: 2, failed: 1, tests: [] },
      { name: 'tests/test_b.py', passed: 1, tests: [{ name: 'test_x', state: 'passed' }] },
    ]);

    const jest = feed('PASS src/a.test.ts (1.2 s)\nFAIL src/b.test.ts');
    expect(jest.files).toMatchObject([
      { name: 'src/a.test.ts', status: 'passed' },
      { name: 'src/b.test.ts', status: 'failed' },
    ]);

    const go = feed('--- PASS: TestA (0.00s)\nok  \tgithub.com/x/q\t0.01s');
    expect(go.files).toMatchObject([
      { name: 'github.com/x/q', status: 'passed', passed: 1, tests: [{ name: 'TestA' }] },
    ]);
  });
});

describe('createOutputParser chained runs', () => {
  test('each runner summary adds to the runs before it, instead of replacing them', () => {
    const counts = feed(
      [
        'bun test v1.4.4',
        ' 83 pass',
        ' 0 fail',
        'Ran 83 tests across 4 files. [38.00ms]',
        ' RUN  v4.1.12 /repo/packages/core',
        ' ✓ src/a.test.ts (12 tests) 6ms',
        '      Tests  12 passed (12)',
      ].join('\n'),
    );
    expect(counts).toMatchObject({ passed: 95, failed: 0, summarized: true });
  });

  test('two bun runs, with their tests listed', () => {
    const counts = feed(
      [
        '(pass) a > one',
        '(fail) a > two',
        ' 1 pass',
        ' 1 fail',
        '(pass) b > one',
        '(skip) b > later',
        ' 1 pass',
        ' 0 fail',
        ' 1 skip',
      ].join('\n'),
    );
    expect(counts).toMatchObject({ passed: 2, failed: 1, skipped: 1 });
  });
});
