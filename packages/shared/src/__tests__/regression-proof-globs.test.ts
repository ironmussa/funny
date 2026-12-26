import { describe, expect, test } from 'bun:test';

import { matchesGlob, matchesGlobList, proofSupportGlobs } from '../regression-proof-globs.js';

describe('regression proof globs', () => {
  test('`**/` also matches no directory, `*` stays inside one', () => {
    expect(matchesGlob('foo.test.ts', '**/*.test.ts')).toBe(true);
    expect(matchesGlob('a/b/foo.test.ts', '**/*.test.ts')).toBe(true);
    expect(matchesGlob('a/foo.test.ts', '*.test.ts')).toBe(false);
    expect(matchesGlob('src/__fixtures__/x.json', '**/__fixtures__/**')).toBe(true);
    expect(matchesGlob('foo.test.tsx', '**/*.test.ts')).toBe(false);
  });

  test('a `!` pattern in a glob list excludes what it matches', () => {
    const globs = ['src/**/*.test.ts', '!**/*.browser.test.ts', '!src/ui/slow.test.ts'];
    expect(matchesGlobList('src/a/foo.test.ts', globs)).toBe(true);
    expect(matchesGlobList('src/a/foo.browser.test.ts', globs)).toBe(false);
    expect(matchesGlobList('src/ui/slow.test.ts', globs)).toBe(false);
    expect(matchesGlobList('lib/foo.test.ts', globs)).toBe(false);
    // Order does not matter, and a list of `!` patterns only matches nothing.
    expect(matchesGlobList('src/a/foo.browser.test.ts', [...globs].reverse())).toBe(false);
    expect(matchesGlobList('src/a/foo.test.ts', ['!**/*.browser.test.ts'])).toBe(false);
  });

  test("a flow's support globs take the place of the defaults", () => {
    expect(proofSupportGlobs([])).toContain('**/__fixtures__/**');
    expect(proofSupportGlobs(undefined)).toContain('**/__fixtures__/**');
    expect(proofSupportGlobs(['data/**'])).toEqual(['data/**']);
  });
});
