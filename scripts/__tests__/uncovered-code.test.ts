import { expect, test } from 'bun:test';

import { type FileScore, uncoveredFindings } from '../uncovered-code';

const score = (path: string, total_cyclomatic: number): FileScore => ({
  path,
  lines: 100,
  function_count: 5,
  total_cyclomatic,
  fan_in: 1,
});

test('only unreached product files with many branches, the most first', () => {
  const scores = [
    score('packages/server/src/some.ts', 40),
    score('packages/server/src/most.ts', 90),
    score('packages/server/src/small.ts', 39),
    score('packages/server/src/tested.ts', 90),
    score('packages/server/src/__tests__/helper.ts', 90),
    score('packages/desktop/scripts/harness.ts', 90),
    score('scripts/tool.ts', 90),
  ];
  const untested = scores.flatMap(({ path }) => (path.endsWith('tested.ts') ? [] : [path]));
  expect(uncoveredFindings(untested, scores).map((line) => JSON.parse(line))).toEqual([
    {
      id: 'uncovered-file:packages/server/src/most.ts',
      lines: 100,
      functions: 5,
      branches: 90,
      importedBy: 1,
    },
    expect.objectContaining({ id: 'uncovered-file:packages/server/src/some.ts' }),
  ]);
});
