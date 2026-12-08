import { beforeEach, describe, expect, test } from 'bun:test';

import { getDiffHighlight, highlightCache } from '@/lib/diff/highlight';

describe('diff highlight cache', () => {
  beforeEach(() => highlightCache.clear());

  test('caches a line once', () => {
    getDiffHighlight('const a = 1;', 'typescript');
    getDiffHighlight('const a = 1;', 'typescript');
    expect(highlightCache.size).toBe(1);
  });

  // Regression: a minified file kept every one of its huge lines, and the
  // cache was bounded only by count.
  test('does not cache a line longer than 2000 characters', () => {
    const long = 'x'.repeat(2_001);
    const html = getDiffHighlight(long, 'typescript');
    expect(html.length).toBeGreaterThanOrEqual(2_001);
    expect(highlightCache.size).toBe(0);
  });

  test('accounts the characters it retains', () => {
    getDiffHighlight('let b = 2;', 'typescript');
    expect(highlightCache.chars).toBeGreaterThan('typescript:let b = 2;'.length);
  });
});
