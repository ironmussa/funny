import { describe, expect, it } from 'bun:test';

import { rankFilePaths } from '@funny/shared/lib/file-search';

import { filterFilePaths, searchFilesAndFolders } from '../../routes/browse.js';

const FILES = [
  'src/components/Button.tsx',
  'src/components/Dialog.tsx',
  'src/components/forms/Input.tsx',
  'src/lib/utils.ts',
  'README.md',
];

describe('searchFilesAndFolders', () => {
  it('surfaces the matching directory itself, not only the files inside it', () => {
    const { files } = searchFilesAndFolders(FILES, 'components');

    // Regression: a query matching a directory name must yield a selectable
    // folder item, not just the files whose path happens to contain it.
    const folder = files.find((f) => f.type === 'folder' && f.path === 'src/components');
    expect(folder).toBeDefined();

    // The files inside still match too (their paths contain the query).
    expect(files.some((f) => f.type === 'file' && f.path === 'src/components/Button.tsx')).toBe(
      true,
    );
  });

  it('ranks the matching folder ahead of its equally-scored children', () => {
    const { files } = searchFilesAndFolders(FILES, 'forms');

    const folderIdx = files.findIndex(
      (f) => f.type === 'folder' && f.path === 'src/components/forms',
    );
    const childIdx = files.findIndex(
      (f) => f.type === 'file' && f.path === 'src/components/forms/Input.tsx',
    );

    expect(folderIdx).toBeGreaterThanOrEqual(0);
    expect(childIdx).toBeGreaterThanOrEqual(0);
    expect(folderIdx).toBeLessThan(childIdx);
  });

  it('derives every ancestor directory level', () => {
    const { files } = searchFilesAndFolders(FILES, 'src');
    const folders = files.filter((f) => f.type === 'folder').map((f) => f.path);
    expect(folders).toContain('src');
  });

  it('still returns files when the query only matches a filename', () => {
    const { files } = searchFilesAndFolders(FILES, 'readme');
    expect(files).toEqual([{ path: 'README.md', type: 'file' }]);
  });

  it('ranks files in the same order as Ctrl+P', () => {
    const all = ['src/my-button-test.ts', 'src/components/Button.tsx', 'src/bu/t/ton.ts'];
    const { files } = searchFilesAndFolders(all, 'button');
    expect(files.filter((f) => f.type === 'file').map((f) => f.path)).toEqual(
      rankFilePaths(all, 'button').map((match) => match.path),
    );
    expect(files[0].path).toBe('src/components/Button.tsx');
  });

  it('reports truncation past the limit', () => {
    const many = Array.from({ length: 10 }, (_, i) => `dir/file${i}.ts`);
    const { files, truncated } = searchFilesAndFolders(many, 'file', 3);
    expect(files).toHaveLength(3);
    expect(truncated).toBe(true);
  });

  it('a query with a wildcard keeps only what the glob matches', () => {
    const all = ['data/b.csv', 'src/csv/view.ts', 'a.csv'];
    expect(searchFilesAndFolders(all, '*.csv').files).toEqual([
      { path: 'a.csv', type: 'file' },
      { path: 'data/b.csv', type: 'file' },
    ]);
  });
});

describe('filterFilePaths', () => {
  it('finds a file that sorts after more files than the limit', () => {
    // Regression: the Files dock asked for the first 10 000 files and filtered
    // them in the browser, so a new PDF behind a large ignored virtualenv was
    // never found. The filter must run over the whole list before the limit.
    const venv = Array.from({ length: 50 }, (_, i) => `.venv-x/lib/m${i}.py`);
    const all = [...venv, 'docs/amazon/Report.pdf'];
    expect(filterFilePaths(all, 'pdf', false).slice(0, 10)).toEqual(['docs/amazon/Report.pdf']);
  });

  it('matches case-insensitively unless asked, keeping the listing order', () => {
    const all = ['b/Notes.PDF', 'a/x.pdf', 'c/y.ts'];
    expect(filterFilePaths(all, 'pdf', false)).toEqual(['b/Notes.PDF', 'a/x.pdf']);
    expect(filterFilePaths(all, 'pdf', true)).toEqual(['a/x.pdf']);
  });

  it('takes globs and exclusions, like the pane does on the files it already has', () => {
    const all = ['docs/Report.pdf', 'docs/pdf_cache.npy', 'src/a.py', 'src/test_a.py'];
    expect(filterFilePaths(all, '*.pdf', false)).toEqual(['docs/Report.pdf']);
    expect(filterFilePaths(all, '*.py, !test_*', false)).toEqual(['src/a.py']);
  });

  it('returns every file for a blank filter', () => {
    expect(filterFilePaths(FILES, '  ', false)).toEqual(FILES);
  });
});
