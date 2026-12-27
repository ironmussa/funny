import { describe, expect, test } from 'bun:test';

import { type CloneGroup, cloneGroups, judgeDuplicates, writtenLines } from '../fallow-dupes';

const A = 'packages/runtime/src/lib/telemetry.ts';
const B = 'packages/server/src/lib/telemetry.ts';

/** One clone group whose copies all start at line 1. */
function group(files: string[], lines: number, introduced = true): CloneGroup {
  return {
    fingerprint: 'dup:test',
    line_count: lines,
    introduced,
    instances: files.map((file) => ({ file, start_line: 1, end_line: lines })),
  };
}

/** The first `count` lines of `file`, written by the change. */
const wrote = (file: string, count: number) =>
  [file, new Set(Array.from({ length: count }, (_, index) => index + 1))] as const;

function verdict(clone: CloneGroup, ...written: ReturnType<typeof wrote>[]) {
  const { blocking, warnings } = judgeDuplicates([clone], new Map(written));
  if (blocking.length > 0) return 'blocks';
  return warnings.length > 0 ? 'warns' : 'silent';
}

describe('judgeDuplicates', () => {
  test('a large copy blocks, from 20 lines written', () => {
    expect(verdict(group([A, B], 20), wrote(B, 20))).toBe('blocks');
    expect(verdict(group([A, B], 19), wrote(B, 19))).toBe('warns');
  });

  test('editing both copies of an old duplicate in step is silent', () => {
    expect(verdict(group([A, B], 52), wrote(A, 1), wrote(B, 1))).toBe('silent');
  });

  test('a duplicate that was already there is never reported', () => {
    expect(verdict(group([A, B], 52, false), wrote(A, 52))).toBe('silent');
  });

  test('a copy needs two places in product code to block', () => {
    const inTest = 'packages/server/src/__tests__/telemetry.test.ts';
    const story = 'packages/client/src/components/Card.stories.tsx';
    expect(verdict(group([A, inTest], 40), wrote(inTest, 40))).toBe('warns');
    expect(verdict(group([inTest, story], 40), wrote(story, 40))).toBe('warns');
    expect(verdict(group([A, B, inTest], 40), wrote(B, 40))).toBe('blocks');
  });

  test('a table written in both database dialects does not block', () => {
    const sqlite = 'packages/shared/src/db/schema-sqlite/runtime-tables.ts';
    const pg = 'packages/shared/src/db/schema.pg.ts';
    expect(verdict(group([sqlite, pg], 45), wrote(sqlite, 45), wrote(pg, 45))).toBe('warns');
    expect(verdict(group([sqlite, pg, A], 45), wrote(A, 45))).toBe('blocks');
  });
});

describe('writtenLines', () => {
  test('numbers the added lines of each file, with context lines and removals', () => {
    const diff = [
      'diff --git a/x.ts b/x.ts',
      '--- a/x.ts',
      '+++ b/x.ts',
      '@@ -1,3 +1,4 @@',
      ' one',
      '-two',
      '+two!',
      '+++ looks like a header',
      ' three',
      '@@ -10 +11 @@ function f() {',
      '-old',
      '+new',
      '\\ No newline at end of file',
      'diff --git a/gone.ts b/gone.ts',
      '--- a/gone.ts',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-bye',
      'diff --git a/y.ts b/y.ts',
      '--- /dev/null',
      '+++ b/y.ts',
      '@@ -0,0 +1,2 @@',
      '+a',
      '+b',
      '',
    ].join('\n');
    const written = writtenLines(diff);
    expect([...(written.get('x.ts') ?? [])]).toEqual([2, 3, 11]);
    expect([...(written.get('y.ts') ?? [])]).toEqual([1, 2]);
    expect(written.size).toBe(2);
  });

  test('leaves out the lines a change moved, and counts a second copy of them', () => {
    const moved = ['const a = 1;', 'const b = 2;'];
    const file = (name: string, sign: string) => [
      `--- a/${name}`,
      `+++ b/${name}`,
      sign === '-' ? '@@ -1,2 +0,0 @@' : '@@ -0,0 +1,2 @@',
      ...moved.map((text) => sign + text),
    ];
    const move = [...file('old.ts', '-'), ...file('new.ts', '+')];
    expect(writtenLines(move.join('\n')).has('new.ts')).toBe(false);
    const copied = writtenLines([...move, ...file('other.ts', '+')].join('\n'));
    expect(copied.get('other.ts')?.size).toBe(2);
  });
});

test('the clone groups are read from the findings of the report', () => {
  const clone = group([A, B], 20);
  const at = { path: A, line: 1 };
  expect(
    cloneGroups([
      { rule: 'code-duplication', location: at, details: clone },
      { rule: 'something-else', location: at, details: group([A], 3) },
    ]),
  ).toEqual([clone]);
});
