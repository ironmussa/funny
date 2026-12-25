import { describe, expect, test } from 'bun:test';

import { disabledBy, disabledFindings } from '../disabled-tests';

describe('what keeps a test from running', () => {
  test.each([
    ["test.skip('adds', async () => {", { marker: 'skip', test: 'adds' }],
    ["it.todo('adds');", { marker: 'todo', test: 'adds' }],
    ["xit('adds', () => {", { marker: 'x', test: 'adds' }],
    ['describe.skip(', { marker: 'skip' }],
    ["describe.if(process.env.BENCH === '1')(", { variable: 'BENCH' }],
    ['test.skipIf(!process.env.E2E)(', { variable: 'E2E' }],
  ])('%s', (text, expected) => {
    expect(disabledBy(text, '')).toEqual(expected);
  });

  test('a variable read through a constant of the file', () => {
    const chosen = 'const suite = RUN ? describe : describe.skip;';
    expect(disabledBy(chosen, 'const RUN = !!process.env.RUN_IT;')).toEqual({ variable: 'RUN_IT' });
    expect(disabledBy('test.skipIf(!RUN)(', 'const RUN = !!process.env.RUN_IT;')).toEqual({
      variable: 'RUN_IT',
    });
  });

  test.each([
    "describe.skipIf(process.platform === 'win32')('hooks', () => {",
    'test.skipIf(!canCreateSymlinks())(',
    'test.skipIf(process.env.NO_WINDOWS)(',
    'hasRenderer && !process.env.NO_WINDOWS ? test : test.skip;',
    `"+test.skip('adds', () => {});",`,
    "const chosen = 'const suite = process.platform ? describe : describe.skip;';",
  ])('it runs somewhere: %s', (text) => {
    expect(disabledBy(text, '')).toBeNull();
  });
});

test('one finding per test and per variable, the oldest first', () => {
  const lines = [
    { file: 'a.test.ts', line: 3, text: "test.skip('adds', () => {", since: '2026-05-01' },
    { file: 'a.test.ts', line: 9, text: 'test.if(process.env.BENCH)(', since: '2026-04-01' },
    { file: 'b.test.ts', line: 1, text: 'describe.if(process.env.BENCH)(', since: '2026-03-01' },
  ];
  expect(disabledFindings(lines, () => '').map((line) => JSON.parse(line))).toEqual([
    {
      id: 'test-needs-variable:BENCH',
      since: '2026-03-01',
      places: ['a.test.ts:9', 'b.test.ts:1'],
    },
    {
      id: 'disabled-test:a.test.ts:adds',
      since: '2026-05-01',
      marker: 'skip',
      places: ['a.test.ts:3'],
    },
  ]);
});
