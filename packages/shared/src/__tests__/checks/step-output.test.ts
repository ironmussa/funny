import { describe, expect, test } from 'bun:test';

import { createStepParser } from '../../checks/step-output';
import type { TaskIssue } from '../../task-progress';

/** Issues (each tagged with step `lint`) and the final report after feeding a whole output (plus the lines a held issue waits for). */
const feed = (output: string) => {
  const parse = createStepParser('lint');
  const issues: TaskIssue[] = [];
  let report = parse('').report;
  for (const line of [...output.split('\n'), '', '', '']) {
    const step = parse(line);
    report = step.report;
    issues.push(...step.issues);
  }
  return { report, issues };
};

describe('createStepParser formats', () => {
  test('eslint stylish: a file line, then its issues', () => {
    const { report, issues } = feed(
      [
        '/home/u/backend/src/user.entity.ts',
        "  1:68  warning  'ManyToOne' is defined but never used  @typescript-eslint/no-unused-vars",
        '  31:7  error  Unused eslint-disable directive (no problems were reported)',
        '',
        '✖ 2 problems (1 error, 1 warning)',
      ].join('\n'),
    );
    expect(report).toMatchObject({ errors: 1, warnings: 1 });
    expect(issues).toMatchObject([
      {
        severity: 'warning',
        file: '/home/u/backend/src/user.entity.ts',
        line: 1,
        column: 68,
        message: "'ManyToOne' is defined but never used (@typescript-eslint/no-unused-vars)",
      },
      {
        severity: 'error',
        file: '/home/u/backend/src/user.entity.ts',
        line: 31,
        column: 7,
        message: 'Unused eslint-disable directive (no problems were reported)',
      },
    ]);
  });

  test('oxlint default output: ⚠ / × heading, then ╭─[file:line:col]', () => {
    const { report, issues } = feed(
      [
        "  ⚠ eslint(no-unused-vars): Variable 'x' is declared but never used.",
        '   ╭─[src/a.ts:1:7]',
        ' 1 │ const x = 1;',
        '   ╰────',
        '  × eslint(no-debugger): `debugger` statement is not allowed',
        '   ╭─[src/b.ts:3:1]',
        'Found 1 warning and 1 error.',
      ].join('\n'),
    );
    expect(report).toMatchObject({ errors: 1, warnings: 1 });
    expect(issues).toMatchObject([
      {
        severity: 'warning',
        file: 'src/a.ts',
        line: 1,
        column: 7,
        message: "eslint(no-unused-vars): Variable 'x' is declared but never used.",
      },
      {
        severity: 'error',
        file: 'src/b.ts',
        line: 3,
        column: 1,
        message: 'eslint(no-debugger): `debugger` statement is not allowed',
      },
    ]);
  });

  test('tsc --pretty and mypy lines', () => {
    const { issues } = feed(
      [
        'apps/core/test/api.e2e-spec.ts:449:27 - error TS2349: This expression is not callable.',
        'src/relay/recorder.py:572: error: Function is missing a return type annotation  [no-untyped-def]',
        'src/relay/config.py:7: note: See https://mypy.readthedocs.io',
      ].join('\n'),
    );
    expect(issues).toMatchObject([
      {
        severity: 'error',
        file: 'apps/core/test/api.e2e-spec.ts',
        line: 449,
        column: 27,
        message: 'TS2349: This expression is not callable.',
      },
      {
        severity: 'error',
        file: 'src/relay/recorder.py',
        line: 572,
        message: 'Function is missing a return type annotation  [no-untyped-def]',
      },
    ]);
  });

  test('ruff concise and full output', () => {
    const { issues } = feed(
      [
        'src/relay/db.py:31:101: E501 Line too long (108 > 100)',
        'F401 [*] `os` imported but unused',
        ' --> src/relay/main.py:1:8',
      ].join('\n'),
    );
    expect(issues).toMatchObject([
      {
        severity: 'error',
        file: 'src/relay/db.py',
        line: 31,
        column: 101,
        message: 'E501 Line too long (108 > 100)',
      },
      {
        severity: 'error',
        file: 'src/relay/main.py',
        line: 1,
        column: 8,
        message: 'F401 [*] `os` imported but unused',
      },
    ]);
  });

  test('prettier --check lists unformatted files as warnings', () => {
    const { issues } = feed(
      'Checking formatting...\n[warn] src/a.ts\n[warn] Code style issues found in the above file.',
    );
    expect(issues).toMatchObject([
      { severity: 'warning', file: 'src/a.ts', message: 'not formatted' },
    ]);
  });

  test.each([
    'All checks passed!',
    'Success: no issues found in 12 source files',
    'All matched files use Prettier code style!',
    'Found 0 warnings and 0 errors.',
  ])('"%s" marks the step clean', (line) => {
    expect(feed(line).report.clean).toBe(true);
  });

  test('oxlint: files and rules from its summary', () => {
    const { report } = feed(
      'Found 0 warnings and 0 errors.\nFinished in 26ms on 812 files with 96 rules using 20 threads.',
    );
    expect(report).toMatchObject({ files: 812, rules: 96, clean: true });
  });

  test('tsc --diagnostics: files and lines, without making them the current line', () => {
    const { report, issues } = feed(
      [
        'Files:              1238',
        'Lines of Library:  40000',
        'Lines of TypeScript: 2000',
        'Memory used:     488215K',
        'Check time:       0.336s',
      ].join('\n'),
    );
    expect(report).toMatchObject({ files: 1238, lines: 42000, errors: 0 });
    expect(report.current).toBeUndefined();
    expect(issues).toEqual([]);
  });

  test("funny's typecheck baseline: one issue per new error", () => {
    const { report, issues } = feed(
      [
        '✗ 2 NEW typecheck error(s) since baseline:',
        '',
        "  packages/server/src/a.test.ts: TS2769: No overload matches this call. / Type 'string' is not assignable to type 'RunnerId'.",
        "  packages/core/src/b.ts: TS2352: Conversion of type 'X' to type 'Y' may be a mistake.",
        '',
        '  If these errors are intentional, refresh the baseline:',
        '    bun run typecheck:refresh',
      ].join('\n'),
    );
    expect(report.errors).toBe(2);
    expect(issues).toMatchObject([
      {
        severity: 'error',
        file: 'packages/server/src/a.test.ts',
        message:
          "TS2769: No overload matches this call. / Type 'string' is not assignable to type 'RunnerId'.",
      },
      {
        severity: 'error',
        file: 'packages/core/src/b.ts',
        message: "TS2352: Conversion of type 'X' to type 'Y' may be a mistake.",
      },
    ]);
  });

  test('blood check: every rejected definition, without its summary', () => {
    const { report, issues } = feed(
      [
        '[check] rejected type_mismatch: expected `i64`, found `str` (app.a) at src/app.blood:3:5 (expr 0)',
        ' --> src/app.blood:3:5',
        '  |',
        '3 |     "x"',
        '[check] rejected type_mismatch: expected `i64`, found `bool` (app.b) at src/app.blood:6:5 (expr 0)',
        ' --> src/app.blood:6:5',
        '  |',
        '6 |     true',
        'error: 2 definition(s) refused',
      ].join('\n'),
    );
    expect(report).toMatchObject({ errors: 2, warnings: 0 });
    expect(report.clean).toBeUndefined();
    expect(issues).toEqual([
      {
        step: 'lint',
        severity: 'error',
        file: 'src/app.blood',
        line: 3,
        column: 5,
        message: 'type_mismatch: expected `i64`, found `str` (app.a)',
      },
      {
        step: 'lint',
        severity: 'error',
        file: 'src/app.blood',
        line: 6,
        column: 5,
        message: 'type_mismatch: expected `i64`, found `bool` (app.b)',
      },
    ]);
  });

  test('blood check: a load error with a second location is one issue', () => {
    const { issues } = feed(
      [
        '[load] rejected duplicate_definition: app.a (first declared at src/app.blood:2:1, duplicate at src/app.blood:3:1) (src/app.blood) at src/app.blood:3:1',
        ' --> src/app.blood:3:1',
        '  |',
        '3 | fn a() -> i64 { 2 }',
        ' at src/app.blood:2:1: first declared here',
        ' --> src/app.blood:2:1',
      ].join('\n'),
    );
    expect(issues).toEqual([
      {
        step: 'lint',
        severity: 'error',
        file: 'src/app.blood',
        line: 3,
        column: 1,
        message:
          'duplicate_definition: app.a (first declared at src/app.blood:2:1, duplicate at src/app.blood:3:1)',
      },
    ]);
  });

  test('blood check: ok is clean', () => {
    expect(feed('ok: check').report).toMatchObject({ errors: 0, clean: true });
  });

  test('tsc -b --diagnostics: the projects add up', () => {
    const { report } = feed('Files: 10\nLines: 100\nFiles: 5\nLines: 50');
    expect(report).toMatchObject({ files: 15, lines: 150 });
  });

  test.each([
    ['Success: no issues found in 42 source files', 42],
    ['Found 3 errors in 2 files (checked 42 source files)', 42],
    ['Checked 12 files in 3ms. No fixes applied.', 12],
  ])('"%s" gives the files checked', (line, files) => {
    expect(feed(line).report.files).toBe(files);
  });
});
