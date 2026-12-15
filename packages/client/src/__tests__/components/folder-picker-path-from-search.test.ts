import { describe, expect, test } from 'bun:test';

import { pathFromSearch } from '@/components/folder-picker/path-from-search';

describe('pathFromSearch', () => {
  test('an absolute Unix path is a path', () => {
    expect(pathFromSearch('/mnt/windows/Users/argen/Downloads')).toBe(
      '/mnt/windows/Users/argen/Downloads',
    );
  });

  test('surrounding spaces are dropped', () => {
    expect(pathFromSearch('  /tmp  ')).toBe('/tmp');
  });

  test('Windows drive and UNC paths are paths', () => {
    expect(pathFromSearch('C:\\Users\\argen')).toBe('C:\\Users\\argen');
    expect(pathFromSearch('d:/work')).toBe('d:/work');
    expect(pathFromSearch('\\\\server\\share')).toBe('\\\\server\\share');
  });

  test('a folder name is a filter, not a path', () => {
    expect(pathFromSearch('Downloads')).toBeNull();
    expect(pathFromSearch('C:')).toBeNull();
    expect(pathFromSearch('')).toBeNull();
  });
});
