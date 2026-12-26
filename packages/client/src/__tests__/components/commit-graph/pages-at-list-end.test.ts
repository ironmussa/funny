import { describe, expect, test } from 'bun:test';

import { FILTER_MAX_SCAN, pagesAtListEnd } from '@/components/commit-graph/graph-entry';

describe('pagesAtListEnd', () => {
  test('an unfiltered graph always pages at its end', () => {
    expect(pagesAtListEnd(false, 80)).toBe(true);
    expect(pagesAtListEnd(false, 50_000)).toBe(true);
  });

  test('a filtered graph pages at its end once the background pager stops, up to a bound', () => {
    expect(pagesAtListEnd(true, 80)).toBe(false);
    expect(pagesAtListEnd(true, FILTER_MAX_SCAN)).toBe(true);
    expect(pagesAtListEnd(true, 20_000)).toBe(false);
  });
});
