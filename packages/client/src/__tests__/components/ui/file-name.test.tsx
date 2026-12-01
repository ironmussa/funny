import { describe, expect, test } from 'bun:test';

import { extensionStart } from '@/components/ui/file-name';

describe('extensionStart', () => {
  test('keeps a real extension whole', () => {
    expect(extensionStart('shell.test.ts', true)).toBe('shell.test'.length);
    expect(extensionStart('package.json', true)).toBe('package'.length);
  });

  test('a long suffix truncates with the name instead of overflowing the row', () => {
    const name = '".funny\\357\\201\\234jobs\\357\\201\\234wZanzxa0f7YbYnaMFr4qL"';
    expect(extensionStart(name, true)).toBe(name.length);
  });

  test('dotfiles and preserveExtension=false have no extension', () => {
    expect(extensionStart('.gitignore', true)).toBe('.gitignore'.length);
    expect(extensionStart('a.ts', false)).toBe('a.ts'.length);
  });
});
