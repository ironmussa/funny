/**
 * Reading a missing module out of a test run's output, and deciding whether
 * the pull request adds it: the forms each runner prints, and how a report is
 * placed in the repository.
 */

import { describe, expect, test } from 'bun:test';

import {
  changedFilesNamedBy,
  isMissingNewModule,
  missingModuleReports,
  withoutMissingModuleReports,
  type BaseFailureContext,
} from '../../services/regression-proof-missing-module.js';
import { inconclusiveBaseFailure } from '../../services/regression-proof.js';

const CHECKOUT = '/tmp/funny-proof-base';

/** The base run of braindog_v3 issue #50, as vitest printed it. */
const BRAINDOG_50 = [
  ' FAIL  src/workspace/player/historyMonitor.test.ts [ src/workspace/player/historyMonitor.test.ts ]',
  `Error: Cannot find module './historyMonitor' imported from ${CHECKOUT}/src/workspace/player/historyMonitor.test.ts`,
  ' Test Files  1 failed (1)',
].join('\n');

function context(over: Partial<BaseFailureContext> = {}): BaseFailureContext {
  return {
    changedFiles: [],
    checkoutPaths: [CHECKOUT],
    existsOnBase: () => false,
    ...over,
  };
}

describe('missing-module reports of a test run', () => {
  test.each([
    [
      'vitest',
      "Error: Cannot find module './x' imported from /repo/src/x.test.ts",
      [{ specifier: './x', importer: '/repo/src/x.test.ts' }],
    ],
    [
      'Node, with its error code',
      "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/repo/src/x.js' imported from /repo/src/x.test.js\n  code: 'ERR_MODULE_NOT_FOUND'",
      [{ specifier: '/repo/src/x.js', importer: '/repo/src/x.test.js' }],
    ],
    [
      'bun test',
      "error: Cannot find module './x' from '/repo/src/x.test.ts'",
      [{ specifier: './x', importer: '/repo/src/x.test.ts' }],
    ],
    [
      'jest',
      "Cannot find module '../lib/x' from 'src/a/x.test.ts'",
      [{ specifier: '../lib/x', importer: 'src/a/x.test.ts' }],
    ],
    [
      'vite transform',
      'Error: Failed to resolve import "@/lib/x" from "src/x.test.tsx". Does the file exist?',
      [{ specifier: '@/lib/x', importer: 'src/x.test.tsx' }],
    ],
    [
      'Node without an importer',
      "Error: Cannot find module '/repo/x.js'",
      [{ specifier: '/repo/x.js' }],
    ],
    [
      'a package',
      "Error: Cannot find package 'left-pad' imported from /repo/src/x.test.ts",
      [{ specifier: 'left-pad', importer: '/repo/src/x.test.ts' }],
    ],
    [
      'two reports, one of them printed twice',
      [
        "Error: Cannot find module './a' imported from /repo/a.test.ts",
        "Error: Cannot find module './b' imported from /repo/b.test.ts",
        "Error: Cannot find module './a' imported from /repo/a.test.ts",
      ].join('\n'),
      [
        { specifier: './a', importer: '/repo/a.test.ts' },
        { specifier: './b', importer: '/repo/b.test.ts' },
      ],
    ],
    ['a syntax error', 'SyntaxError: Unexpected token', []],
    ['an assertion', 'AssertionError: expected 1 to be 2', []],
  ])('%s', (_name, output, reports) => {
    expect(missingModuleReports(output)).toEqual(reports);
  });

  test('removing the reports leaves the other errors of the output', () => {
    const output = `${BRAINDOG_50}\nSyntaxError: Unexpected token\n code: 'ERR_MODULE_NOT_FOUND'`;
    const rest = withoutMissingModuleReports(output);
    expect(rest).not.toContain('Cannot find module');
    expect(rest).not.toContain('ERR_MODULE_NOT_FOUND');
    expect(rest).toContain('SyntaxError: Unexpected token');
  });
});

describe('the changed file a report names', () => {
  test.each<
    [string, { specifier: string; importer?: string }, Partial<BaseFailureContext>, string[]]
  >([
    [
      'relative, importer under the checkout',
      { specifier: './monitor', importer: `${CHECKOUT}/src/player/monitor.test.ts` },
      { changedFiles: ['src/player/monitor.ts', 'src/player/monitor.test.ts'] },
      ['src/player/monitor.ts'],
    ],
    [
      'relative to a parent directory, a .tsx file',
      { specifier: '../ui/Panel', importer: `${CHECKOUT}/src/a/panel.test.tsx` },
      { changedFiles: ['src/ui/Panel.tsx', 'src/a/panel.test.tsx'] },
      ['src/ui/Panel.tsx'],
    ],
    [
      'a .js specifier names the .ts file',
      { specifier: './x.js', importer: `${CHECKOUT}/src/x.test.ts` },
      { changedFiles: ['src/x.ts', 'src/x.test.ts'] },
      ['src/x.ts'],
    ],
    [
      'a directory names its index file',
      { specifier: './feature', importer: `${CHECKOUT}/src/feature.test.ts` },
      { changedFiles: ['src/feature/index.ts', 'src/feature.test.ts'] },
      ['src/feature/index.ts'],
    ],
    [
      'importer printed relative to the rule cwd',
      { specifier: './x', importer: 'src/x.test.ts' },
      {
        changedFiles: ['packages/app/src/x.ts', 'packages/app/src/x.test.ts'],
        cwd: 'packages/app',
      },
      ['packages/app/src/x.ts'],
    ],
    [
      'importer printed relative to the repository root',
      { specifier: './x', importer: 'packages/app/src/x.test.ts' },
      {
        changedFiles: ['packages/app/src/x.ts', 'packages/app/src/x.test.ts'],
        cwd: 'packages/app',
      },
      ['packages/app/src/x.ts'],
    ],
    [
      'absolute specifier under the checkout',
      { specifier: `${CHECKOUT}/src/x.js` },
      { changedFiles: ['src/x.ts'] },
      ['src/x.ts'],
    ],
    [
      '@/ alias',
      { specifier: '@/lib/x', importer: 'src/x.test.tsx' },
      { changedFiles: ['packages/client/src/lib/x.ts'] },
      ['packages/client/src/lib/x.ts'],
    ],
    [
      '~/ alias',
      { specifier: '~/lib/x', importer: 'src/x.test.tsx' },
      { changedFiles: ['src/lib/x.ts'] },
      ['src/lib/x.ts'],
    ],
    [
      'an alias only matches at a directory boundary',
      { specifier: '@/lib/x', importer: 'src/x.test.tsx' },
      { changedFiles: ['src/mylib/x.ts', 'src/lib/xy.ts'] },
      [],
    ],
    [
      'a package name names no file',
      { specifier: 'x', importer: `${CHECKOUT}/src/x.test.ts` },
      { changedFiles: ['src/x.ts', 'x.ts'] },
      [],
    ],
    [
      'a relative specifier without an importer',
      { specifier: './x' },
      { changedFiles: ['x.ts'] },
      [],
    ],
    [
      'an importer outside the checkout',
      { specifier: './x', importer: '/elsewhere/src/x.test.ts' },
      { changedFiles: ['src/x.ts', 'src/x.test.ts'] },
      [],
    ],
    [
      'a module the pull request does not change',
      { specifier: './helpers', importer: `${CHECKOUT}/src/x.test.ts` },
      { changedFiles: ['src/x.ts', 'src/x.test.ts'] },
      [],
    ],
    [
      'a path that leaves the repository',
      { specifier: '../../x', importer: `${CHECKOUT}/x.test.ts` },
      { changedFiles: ['x.ts', 'x.test.ts'] },
      [],
    ],
  ])('%s', (_name, report, over, files) => {
    expect(changedFilesNamedBy(report, context(over))).toEqual(files);
  });

  test('a changed file that exists on the base is not a new module', () => {
    const report = { specifier: './x', importer: `${CHECKOUT}/src/x.test.ts` };
    const changedFiles = ['src/x.ts', 'src/x.test.ts'];
    expect(isMissingNewModule(report, context({ changedFiles }))).toBe(true);
    expect(isMissingNewModule(report, context({ changedFiles, existsOnBase: () => true }))).toBe(
      false,
    );
  });
});

describe('a base failure by a missing module', () => {
  const changedFiles = [
    'src/workspace/player/historyMonitor.ts',
    'src/workspace/player/historyMonitor.test.ts',
  ];
  const existsOnBase = (file: string) => file.endsWith('.test.ts');
  const failedWith = (output: string) => ({ kind: 'exited' as const, exitCode: 1, output });

  test.each<[string, string, Partial<BaseFailureContext> | null, string | null]>([
    ['a module the pull request adds', BRAINDOG_50, { changedFiles, existsOnBase }, null],
    [
      'a module the pull request does not add',
      BRAINDOG_50.replace("'./historyMonitor'", "'./helpers'"),
      { changedFiles, existsOnBase },
      "imports './helpers'",
    ],
    [
      'an added module beside a syntax error',
      `${BRAINDOG_50}\nSyntaxError: Unexpected token`,
      { changedFiles, existsOnBase },
      'could not load',
    ],
    [
      'an added module beside a module nobody adds',
      `${BRAINDOG_50}\nError: Cannot find package 'left-pad' imported from ${CHECKOUT}/src/workspace/player/historyMonitor.test.ts`,
      { changedFiles, existsOnBase },
      "imports 'left-pad'",
    ],
    [
      'a module that exists on the base',
      BRAINDOG_50,
      { changedFiles, existsOnBase: () => true },
      "imports './historyMonitor'",
    ],
    [
      'a load error with no module to read',
      'ReferenceError: foo is not defined',
      { changedFiles, existsOnBase },
      'could not load',
    ],
    ['no context', BRAINDOG_50, null, 'could not load'],
  ])('%s', (_name, output, over, expected) => {
    const why = inconclusiveBaseFailure(failedWith(output), over ? context(over) : undefined);
    if (expected === null) expect(why).toBeNull();
    else expect(why).toContain(expected);
  });
});
