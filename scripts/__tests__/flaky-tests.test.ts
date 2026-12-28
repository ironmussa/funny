import { describe, expect, test } from 'bun:test';

import { createOutputParser } from '../../packages/shared/src/checks';
import { type FailedTest, type FlakyFile, flakyFindings } from '../flaky-tests';

const folders = new Map([['@funny/server', 'packages/server']]);
/** A record of run N, on day N of the month. */
const flaky = (run_id: string, file = './src/a.test.ts'): FlakyFile => ({
  run_id,
  suite: '@funny/server',
  file,
  time: Date.UTC(2026, 11, Number(run_id)),
});
const failed = (run_id: string, more: Partial<FailedTest> = {}): FailedTest => ({
  run_id,
  suite: '@funny/server',
  file: '/home/someone/checkout/packages/server/src/a.test.ts',
  test: 'a > works',
  ...more,
});
const read = (lines: string[]) => lines.map((line) => JSON.parse(line));

describe('the flaky test files', () => {
  test('one failure under load is not a finding, two runs are', () => {
    expect(flakyFindings([flaky('1'), flaky('1')], [], folders)).toEqual([]);
    expect(read(flakyFindings([flaky('1'), flaky('2')], [], folders))).toEqual([
      { id: 'flaky-test:packages/server/src/a.test.ts', runs: 2, last: '2026-12-02', tests: [] },
    ]);
  });

  test('more runs of the same tests are the same finding, with its new count and day', () => {
    const [twice] = read(flakyFindings([flaky('1'), flaky('2')], [failed('1')], folders));
    const failures = [failed('1'), failed('2'), failed('3')];
    const [more] = read(flakyFindings([flaky('3'), flaky('1'), flaky('2')], failures, folders));
    expect(more).toEqual({ ...twice, runs: 3, last: '2026-12-03' });
  });

  test('names the tests of that file and of those runs, without private paths', () => {
    const library = '/x/node_modules/@testing-library/dom/config.js';
    const failures = [
      failed('1', { error: 'timed out\n  in /home/someone/checkout/a.ts' }),
      failed('2', { file: library, test: 'a > inside a library' }),
      failed('2', { file: library, test: 'b > of another file' }),
      failed('2', { file: '/x/packages/server/src/b.test.ts', test: 'b > works' }),
      failed('9', { test: 'a > really broken' }),
    ];
    const [finding] = read(flakyFindings([flaky('1'), flaky('2')], failures, folders));
    expect(finding.tests).toEqual([
      { test: 'a > inside a library' },
      { test: 'a > works', error: 'timed out   in <path>' },
    ]);
  });

  test.each(['src/a.test.ts', './src/a.test.ts'])(
    'names a test recorded with its file relative to the package: %s',
    (file) => {
      const failures = [
        failed('1', { file }),
        failed('1', { file: 'src/b.test.ts', test: 'b > works' }),
        failed('1', { file: 'lib/src/a.test.ts', test: 'c > works' }),
        failed('1', { file, suite: '@funny/core', test: 'd > works' }),
        failed('1', { file: undefined, test: 'e > works' }),
      ];
      const [finding] = read(flakyFindings([flaky('1'), flaky('2')], failures, folders));
      expect(finding.tests).toEqual([{ test: 'a > works' }]);
    },
  );

  test('names a test that timed out and one that failed in a helper, from what bun printed', () => {
    const parse = createOutputParser();
    const output = [
      'bun test v1.5.0 (9749a871a)',
      '',
      'src/a.test.ts:',
      '(fail) a > waits [50.11ms]',
      '  ^ this test timed out after 50ms.',
      '331 |     throw new ProcessExecutionError(message);',
      '                ^',
      'ProcessExecutionError: git failed: exit 128',
      '      at executeSync (/home/someone/checkout/packages/core/src/git/process.ts:331:11)',
      '      at <anonymous> (/home/someone/checkout/packages/server/src/a.test.ts:8:24)',
      '(fail) a > commits [0.77ms]',
      '',
      ' 0 pass',
      ' 2 fail',
    ];
    const counts = output.map(parse).at(-1);
    const failures = (counts?.failures ?? []).map(({ name, file, message }): FailedTest =>
      failed('1', { test: name, file, error: message }),
    );
    const [finding] = read(flakyFindings([flaky('1'), flaky('2')], failures, folders));
    expect(finding.tests).toEqual([
      // `publicText` masks numbers, and this name for having the length of an id.
      { test: 'a > commits', error: '<id>: git failed: exit <n>' },
      { test: 'a > waits', error: 'this test timed out after <n>ms.' },
    ]);
  });
});
