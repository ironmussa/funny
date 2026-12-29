import { describe, expect, test } from 'bun:test';

import type { PullRequestFile } from '@funny/core/github-app';
import type { FactoryChangeKind } from '@funny/shared/contracts/factory';

import { proofPlanOf } from '../../../services/factory/test-guard/index.js';

const globs = {
  rules: [{ globs: ['**/*.test.ts', '**/*.test.tsx'], command: 'bun test {{files}}' }],
  changeKinds: ['tests', 'cleanup'] satisfies FactoryChangeKind[],
};

const file = (
  path: string,
  lines: string[],
  over: Partial<PullRequestFile> = {},
): PullRequestFile => ({
  path,
  status: 'modified',
  additions: lines.filter((line) => line.startsWith('+')).length,
  deletions: lines.filter((line) => line.startsWith('-')).length,
  patch: ['@@ -1,3 +1,3 @@', ...lines].join('\n'),
  ...over,
});

const plan = (claimed: FactoryChangeKind, ...files: PullRequestFile[]) =>
  proofPlanOf(claimed, globs, { files, truncated: false });

const testEdit = file('src/a.test.ts', ['-  await sleep(10);', '+  await ready;']);
const codeEdit = file('src/a.ts', ['-return 1;', '+return 2;']);

describe('what the proof of a change must show', () => {
  test('a change to tests holds for test and support files only', () => {
    expect(plan('tests', testEdit)).toEqual({ kind: 'tests', refusal: null, impossible: false });
    const fixture = file('src/__fixtures__/a.json', ['+{}'], { status: 'added' });
    expect(plan('tests', testEdit, fixture).kind).toBe('tests');
    // More lines removed than added, as in #744.
    const shorter = file('packages/client/src/__tests__/components/DevicePane.test.tsx', [
      ...Array.from({ length: 58 }, (_, i) => `-  const old${i} = ${i};`),
      ...Array.from({ length: 40 }, (_, i) => `+  const now${i} = ${i};`),
    ]);
    expect(plan('tests', shorter)).toMatchObject({ kind: 'tests', refusal: null });
  });

  const refused: Array<[string, FactoryChangeKind, PullRequestFile[], string]> = [
    ['a code file too', 'tests', [testEdit, codeEdit], 'src/a.ts'],
    [
      'only a fixture',
      'tests',
      [file('src/__fixtures__/a.json', ['+{}'])],
      'no test the proof can run',
    ],
    [
      'a removed test file',
      'tests',
      [testEdit, file('src/b.test.ts', ["-test('b', () => {});"], { status: 'removed' })],
      'weakens a test in src/b.test.ts',
    ],
    [
      'an added skip',
      'tests',
      [file('src/a.test.ts', ["-test('a', () => {", "+test.skip('a', () => {"])],
      'weakens a test',
    ],
    [
      'a cleanup that adds a suppression',
      'cleanup',
      [file('src/a.ts', ['+// eslint-disable-next-line no-console', '+console.log(1);'])],
      'src/a.ts',
    ],
    [
      'a cleanup that adds a suppression to a story',
      'cleanup',
      [file('src/a.stories.tsx', ['+// @ts-nocheck'])],
      'src/a.stories.tsx',
    ],
    [
      'a cleanup that adds a suppression to a test',
      'cleanup',
      [codeEdit, file('src/a.test.ts', ['+// @ts-ignore', '+use(old);'])],
      'src/a.test.ts',
    ],
    [
      'a cleanup that changes the type-check configuration',
      'cleanup',
      [codeEdit, file('tsconfig.json', ['-"strict": true', '+"strict": false'])],
      'tsconfig.json',
    ],
    [
      'a cleanup whose code file has no diff',
      'cleanup',
      [file('src/big.ts', [], { additions: 9000, patch: undefined })],
      'src/big.ts',
    ],
  ];
  for (const [what, claimed, files, why] of refused) {
    test(`refused: ${what}`, () => {
      const result = plan(claimed, ...files);
      expect(result.kind).toBe('behavior');
      expect(result.refusal).toStartWith('This was taken as a');
      expect(result.refusal).toContain(why);
    });
  }

  test('a cleanup of code holds, with or without a changed test', () => {
    const removed = file('src/dead.ts', ['-export const dead = 1;'], { status: 'removed' });
    expect(plan('cleanup', removed, codeEdit)).toEqual({
      kind: 'cleanup',
      refusal: null,
      impossible: false,
    });
    expect(plan('cleanup', codeEdit, testEdit).kind).toBe('cleanup');
  });

  test('a list of files that was not read whole refuses every kind, and is not impossible', () => {
    for (const change of [null, { files: [testEdit], truncated: true }]) {
      expect(proofPlanOf('tests', globs, change)).toEqual({
        kind: 'behavior',
        refusal:
          'This was taken as a change to tests only, but its list of files could not be read whole.',
        impossible: false,
      });
    }
  });

  test('a kind the flow does not allow is no claim', () => {
    const { rules } = globs;
    expect(proofPlanOf('cleanup', { rules }, { files: [codeEdit], truncated: false })).toEqual({
      kind: 'behavior',
      refusal: null,
      impossible: false,
    });
    expect(
      proofPlanOf(
        'cleanup',
        { rules, changeKinds: ['tests'] },
        { files: [codeEdit], truncated: false },
      ).kind,
    ).toBe('behavior');
  });

  test('a behavior proof is impossible only when every file is one copied onto the base', () => {
    expect(plan('behavior', testEdit).impossible).toBe(true);
    expect(plan('behavior', testEdit, codeEdit).impossible).toBe(false);
    // No test: the proof is skipped, not impossible.
    expect(plan('behavior', file('src/__fixtures__/a.json', ['+{}'])).impossible).toBe(false);
    // A removed file is not copied, so the base differs from the head.
    const removed = file('src/b.test.ts', ['-x'], { status: 'removed' });
    expect(plan('behavior', testEdit, removed).impossible).toBe(false);
  });

  test('a proof with a new test file only is impossible too', () => {
    const added = file('src/b.test.ts', ['+x'], { status: 'added' });
    expect(plan('behavior', added).impossible).toBe(true);
  });
});
