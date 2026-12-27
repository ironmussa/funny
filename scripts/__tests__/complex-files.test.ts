import { describe, expect, test } from 'bun:test';

import { type ComplexFunction, complexFindings, complexFunctions } from '../complex-files';

const PATH = 'packages/server/src/a.ts';
const fn = (cognitive: number, path = PATH, line = 10): ComplexFunction => ({
  path,
  name: `f${cognitive}`,
  line,
  line_count: 50,
  cyclomatic: 12,
  cognitive,
});
const file = (commits: number, path = PATH) => ({ path, commits, fan_in: 3 });

describe('the complex files that change often', () => {
  test('one finding per file, with its functions from the most complex', () => {
    const [line = ''] = complexFindings([fn(16), fn(30)], [file(20)]);
    expect(JSON.parse(line)).toEqual({
      id: `complex-file:${PATH}`,
      commitsIn6Months: 20,
      importedBy: 3,
      functions: [
        { name: 'f30', line: 10, lines: 50, cognitive: 30, cyclomatic: 12 },
        { name: 'f16', line: 10, lines: 50, cognitive: 16, cyclomatic: 12 },
      ],
    });
  });

  test('it needs both: complex and changed often', () => {
    expect(complexFindings([fn(29)], [file(90)])).toEqual([]);
    expect(complexFindings([fn(90)], [file(19)])).toEqual([]);
    expect(complexFindings([fn(90)], [])).toEqual([]);
  });

  test('the worst first, without tests', () => {
    const other = 'packages/server/src/b.ts';
    const suite = 'packages/server/src/__tests__/c.test.ts';
    const functions = [fn(30), fn(80, other), fn(99, suite)];
    const ids = complexFindings(functions, [file(20), file(20, other), file(50, suite)]).map(
      (line) => JSON.parse(line).id,
    );
    expect(ids).toEqual([`complex-file:${other}`, `complex-file:${PATH}`]);
  });
});

test('a function over two limits is counted once, and other rules are left out', () => {
  const finding = (rule: string, details: ComplexFunction) => ({
    rule,
    location: { path: details.path, line: details.line },
    details,
  });
  expect(
    complexFunctions([
      finding('high-cognitive-complexity', fn(30)),
      finding('high-crap-score', fn(30)),
      finding('high-cyclomatic-complexity', fn(16)),
      finding('untested-export', fn(20)),
    ]),
  ).toEqual([fn(30), fn(16)]);
});
