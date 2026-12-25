import { describe, expect, test } from 'bun:test';

import type { CloneGroup } from '../fallow-dupes';
import { duplicateFindings } from '../old-duplicates';

const A = 'packages/runtime/src/a.ts';
const B = 'packages/server/src/b.ts';

const group = (files: string[], lines: number, start = 1, fingerprint = 'dup:1'): CloneGroup => ({
  fingerprint,
  line_count: lines,
  instances: files.map((file) => ({ file, start_line: start, end_line: start + lines - 1 })),
});
const parsed = (groups: CloneGroup[]) => duplicateFindings(groups).map((line) => JSON.parse(line));

describe('the old duplicates', () => {
  test('the copies of the same files are one finding, the most lines first', () => {
    const C = 'packages/client/src/c.ts';
    expect(parsed([group([C, C], 30), group([B, A], 20), group([A, B], 25, 100)])).toEqual([
      {
        id: `duplicate:${A} + ${B}`,
        copies: 2,
        largest: [
          { lines: 25, places: [`${A}:100-124`, `${B}:100-124`] },
          { lines: 20, places: [`${B}:1-20`, `${A}:1-20`] },
        ],
      },
      expect.objectContaining({ id: `duplicate:${C}` }),
    ]);
  });

  test('an edit or a move of the copy keeps its id', () => {
    const [before] = parsed([group([A, B], 25)]);
    const [after] = parsed([group([A, B], 24, 80, 'dup:2')]);
    expect(after.id).toBe(before.id);
  });

  test('small copies, tests and the tables of both dialects are not findings', () => {
    const testFile = 'packages/server/src/__tests__/b.test.ts';
    const tables = [
      'packages/shared/src/db/schema.pg.ts',
      'packages/shared/src/db/schema-sqlite/auth-tables.ts',
    ];
    expect(parsed([group([A, B], 19), group([A, testFile], 40), group(tables, 40)])).toEqual([]);
  });

  test('a copy in a test does not change the id', () => {
    expect(parsed([group([A, 'packages/x/__tests__/a.ts', B], 20)])[0].id).toBe(
      `duplicate:${A} + ${B}`,
    );
  });
});
