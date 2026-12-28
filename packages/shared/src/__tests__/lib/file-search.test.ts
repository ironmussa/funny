import { describe, expect, test } from 'bun:test';

import { fileSearchHighlightIndices, rankFilePaths, scoreFilePath } from '../../lib/file-search';

describe('scoreFilePath', () => {
  test('prefers word starts while preserving fuzzy highlight indices', () => {
    expect(scoreFilePath('src/users/service.ts', 'us', false)?.indices).toEqual([4, 5]);
    expect(scoreFilePath('src/users/service.ts', 'uv', false)?.indices).toEqual([4, 13]);
    expect(scoreFilePath('src/users/my-service.ts', 'ms', false)?.indices).toEqual([10, 13]);
  });

  test('supports exact-case bonuses', () => {
    const insensitive = scoreFilePath('src/UserService.ts', 'Us', false);
    const sensitive = scoreFilePath('src/UserService.ts', 'Us', true);

    expect(sensitive?.score).toBeGreaterThan(insensitive?.score ?? 0);
    expect(sensitive?.indices).toEqual(insensitive?.indices);
  });

  test('rejects paths whose characters do not match in order', () => {
    expect(scoreFilePath('src/UserService.ts', 'xyz', false)).toBeNull();
  });

  test('prefers a contiguous filename highlight over earlier directory characters', () => {
    const path = 'packages/client/src/hooks/use-slash-skills.ts';

    expect(fileSearchHighlightIndices(path, 'slash')).toEqual([30, 31, 32, 33, 34]);
  });

  test('falls back to full-path fuzzy indices when the filename cannot satisfy the query', () => {
    const path = 'packages/runner-protocol-rust/target/debug/deps/libhashbrown.rlib';

    expect(fileSearchHighlightIndices(path, 'slash')).toEqual([7, 23, 31, 46, 51]);
  });
});

describe('rankFilePaths', () => {
  const ranked = (paths: string[], query: string) =>
    rankFilePaths(paths, query).map((match) => match.path);

  test('a lowercase query finds the capitals of a camel-case name', () => {
    const paths = ['src/tests/blob.ts', 'src/thread/ThreadSearchBar.tsx'];
    expect(ranked(paths, 'tsb')[0]).toBe('src/thread/ThreadSearchBar.tsx');
  });

  test('a later word start does not lose a path that contains the query', () => {
    expect(ranked(['a/latest/t.x'], 'test')).toEqual(['a/latest/t.x']);
  });

  test('a letter of a parent directory does not hide the filename match', () => {
    expect(rankFilePaths(['src/lib/auth/session.ts'], 'session')[0].indices).toEqual([
      13, 14, 15, 16, 17, 18, 19,
    ]);
  });

  test('an uppercase letter makes the query case-sensitive', () => {
    expect(ranked(['readme.md', 'README.md'], 'READ')).toEqual(['README.md']);
    expect(ranked(['readme.md', 'README.md'], 'read')).toHaveLength(2);
  });

  test('a query with a wildcard is a glob, not a fuzzy match', () => {
    const paths = ['data/sales.csv', 'src/csv.ts', 'a.csv', 'src/csv/view.ts'];
    expect(rankFilePaths(paths, '*.csv')).toEqual([
      { path: 'a.csv', score: 0, indices: [] },
      { path: 'data/sales.csv', score: 0, indices: [] },
    ]);
    expect(ranked(paths, 'src/**/*.ts')).toEqual(['src/csv.ts', 'src/csv/view.ts']);
    expect(ranked(paths, '*.{csv,ts}, !view*')).toEqual(['a.csv', 'src/csv.ts', 'data/sales.csv']);
    expect(ranked(paths, '*.CSV')).toEqual([]);
  });
});
