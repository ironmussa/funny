import { describe, expect, test } from 'bun:test';

import { createFileFilter, fileFilterRanges, filterByPath } from '../file-filter.js';

const FILES = [
  'README.md',
  'docs/amazon/Report.pdf',
  'docs/notes.pdf',
  'docs/pdf_cache.npy',
  'src/app.py',
  'src/lib/test_app.py',
  'src/lib/util.ts',
  'src/lib/util.test.ts',
];

function kept(filter: string, caseSensitive = false): string[] {
  const matches = createFileFilter(filter, caseSensitive);
  return matches ? FILES.filter(matches) : FILES;
}

describe('createFileFilter', () => {
  test('a blank filter keeps every file', () => {
    expect(createFileFilter('', false)).toBeNull();
    expect(createFileFilter('  , ', false)).toBeNull();
  });

  test('a plain term is a substring of the path', () => {
    expect(kept('pdf')).toEqual(['docs/amazon/Report.pdf', 'docs/notes.pdf', 'docs/pdf_cache.npy']);
    expect(kept('lib/util')).toEqual(['src/lib/util.ts', 'src/lib/util.test.ts']);
  });

  test('a glob without a slash matches the file name in any folder', () => {
    expect(kept('*.pdf')).toEqual(['docs/amazon/Report.pdf', 'docs/notes.pdf']);
    expect(kept('test_*')).toEqual(['src/lib/test_app.py']);
    expect(kept('util.?s')).toEqual(['src/lib/util.ts']);
  });

  test('a glob with a slash matches the path, and * stays in one folder', () => {
    expect(kept('docs/*.pdf')).toEqual(['docs/notes.pdf']);
    expect(kept('docs/**/*.pdf')).toEqual(['docs/amazon/Report.pdf', 'docs/notes.pdf']);
    expect(kept('lib/*.ts')).toEqual(['src/lib/util.ts', 'src/lib/util.test.ts']);
    expect(kept('/lib/*.ts')).toEqual([]);
    expect(kept('/src/*.py')).toEqual(['src/app.py']);
  });

  test('a trailing slash keeps everything under the folder', () => {
    expect(kept('doc*/')).toEqual([
      'docs/amazon/Report.pdf',
      'docs/notes.pdf',
      'docs/pdf_cache.npy',
    ]);
  });

  test('braces list alternatives', () => {
    expect(kept('*.{pdf,md}')).toEqual(['README.md', 'docs/amazon/Report.pdf', 'docs/notes.pdf']);
  });

  test('commas join terms, and ! leaves files out', () => {
    expect(kept('*.md, *.ts')).toEqual(['README.md', 'src/lib/util.ts', 'src/lib/util.test.ts']);
    expect(kept('pdf, !*.npy')).toEqual(['docs/amazon/Report.pdf', 'docs/notes.pdf']);
    expect(kept('!docs/, !*.py, !*.ts')).toEqual(['README.md']);
  });

  test('matches case-insensitively unless asked', () => {
    expect(kept('*.PDF')).toEqual(['docs/amazon/Report.pdf', 'docs/notes.pdf']);
    expect(kept('*.PDF', true)).toEqual([]);
    expect(kept('report', true)).toEqual([]);
  });

  test('characters that mean something in a regular expression are literal', () => {
    const matches = createFileFilter('a+b(1).[x]*', false);
    expect(matches?.('dir/a+b(1).[x].txt')).toBe(true);
    expect(matches?.('dir/aab1.x.txt')).toBe(false);
  });

  test('an unclosed brace is a literal character', () => {
    const matches = createFileFilter('*{draft', false);
    expect(matches?.('notes{draft')).toBe(true);
    expect(matches?.('notes-draft')).toBe(false);
  });

  test('backslashes are path separators', () => {
    expect(kept('docs\\*.pdf')).toEqual(['docs/notes.pdf']);
  });
});

describe('filterByPath', () => {
  const items = FILES.map((path) => ({ path }));

  test('keeps the items whose path matches, in their order', () => {
    expect(filterByPath(items, '*.pdf', false, (item) => item.path)).toEqual([
      { path: 'docs/amazon/Report.pdf' },
      { path: 'docs/notes.pdf' },
    ]);
  });

  test('a blank filter keeps the same list', () => {
    expect(filterByPath(items, ' ', false, (item) => item.path)).toBe(items);
  });
});

describe('fileFilterRanges', () => {
  const highlighted = (path: string, filter: string, from = 0) =>
    fileFilterRanges(path, filter, from).map(({ start, end }) =>
      path.slice(from).slice(start, end),
    );

  test('a glob highlights its literal text', () => {
    expect(highlighted('metrics/seeds/catalog.csv', '*.csv')).toEqual(['.csv']);
    expect(highlighted('src/lib/test_app.py', 'SRC/**/test_*.py')).toEqual([
      'src/',
      'test_',
      '.py',
    ]);
    expect(highlighted('a/b.ts', '*.{js,ts}')).toEqual(['.ts']);
  });

  test('a plain term highlights every place it is in', () => {
    expect(highlighted('docs/doc.md', 'doc')).toEqual(['doc', 'doc']);
  });

  test('joins the terms and leaves out the excluded ones', () => {
    expect(highlighted('src/app.ts', 'app, *.ts, !app*')).toEqual(['app.ts']);
    expect(highlighted('src/app.ts', '*.csv')).toEqual([]);
  });

  test('gives the ranges of the file name alone', () => {
    expect(highlighted('src/app.ts', 'src/*.ts', 4)).toEqual(['.ts']);
    expect(highlighted('src/app.ts', 'src/ap', 4)).toEqual(['ap']);
  });
});
