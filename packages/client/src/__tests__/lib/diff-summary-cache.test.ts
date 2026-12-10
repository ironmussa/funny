import { describe, expect, test } from 'bun:test';

import {
  DIFF_SUMMARY_CACHE_LIMIT,
  DIFF_SUMMARY_REUSE_MS,
  createDiffSummaryCache,
  gitStatusSnapshot,
} from '@/lib/diff-summary-cache';

const summary = { files: [], total: 0, truncated: false };

function clock() {
  let now = 1_000;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

describe('diff summary cache', () => {
  test('reuses a summary for the same context and git status', () => {
    const cache = createDiffSummaryCache(clock().now);
    cache.put('thread:t1', 'main:1:2:3', summary);
    expect(cache.take('thread:t1', 'main:1:2:3')).toBe(summary);
  });

  test('a different git status asks again', () => {
    const cache = createDiffSummaryCache(clock().now);
    cache.put('thread:t1', 'main:1:2:3', summary);
    expect(cache.take('thread:t1', 'main:2:2:3')).toBeNull();
  });

  test('an unknown git status never reuses', () => {
    const cache = createDiffSummaryCache(clock().now);
    cache.put('thread:t1', null, summary);
    expect(cache.take('thread:t1', null)).toBeNull();
    cache.put('thread:t1', 'main:1:2:3', summary);
    expect(cache.take('thread:t1', null)).toBeNull();
  });

  test('a summary older than the reuse window asks again, and reuse does not extend it', () => {
    const c = clock();
    const cache = createDiffSummaryCache(c.now);
    cache.put('thread:t1', 's', summary);
    c.advance(DIFF_SUMMARY_REUSE_MS - 1);
    expect(cache.take('thread:t1', 's')).toBe(summary);
    c.advance(2);
    expect(cache.take('thread:t1', 's')).toBeNull();
  });

  test('keeps only the most recently loaded contexts', () => {
    const cache = createDiffSummaryCache(clock().now);
    for (let i = 0; i <= DIFF_SUMMARY_CACHE_LIMIT; i++) cache.put(`thread:${i}`, 's', summary);
    expect(cache.take('thread:0', 's')).toBeNull();
    expect(cache.take(`thread:${DIFF_SUMMARY_CACHE_LIMIT}`, 's')).toBe(summary);
  });

  test('the snapshot is null until the dirty count is known', () => {
    expect(gitStatusSnapshot('main', undefined, 1, 1)).toBeNull();
    expect(gitStatusSnapshot('main', 0, undefined, undefined)).toBe('main:0:0:0');
  });
});
