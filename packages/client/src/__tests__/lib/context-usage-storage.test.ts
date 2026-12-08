import { beforeEach, describe, expect, test } from 'bun:test';

import {
  loadContextUsage,
  removeContextUsage,
  saveContextUsage,
  sweepExpiredContextUsage,
} from '@/lib/context-usage-storage';

describe('context-usage-storage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test('round-trips context usage for a thread', () => {
    const usage = {
      cumulativeInputTokens: 100,
      lastInputTokens: 40,
      lastOutputTokens: 20,
    };

    saveContextUsage('thread-1', usage);

    expect(loadContextUsage('thread-1')).toEqual(usage);
  });

  test('returns undefined for missing or invalid entries', () => {
    expect(loadContextUsage('missing')).toBeUndefined();
    localStorage.setItem('funny:contextUsage:bad', '{not-json');
    expect(loadContextUsage('bad')).toBeUndefined();
  });

  test('expires entries older than seven days', () => {
    const key = 'funny:contextUsage:old';
    localStorage.setItem(
      key,
      JSON.stringify({
        cumulativeInputTokens: 10,
        lastInputTokens: 5,
        lastOutputTokens: 2,
        savedAt: Date.now() - 8 * 24 * 60 * 60 * 1000,
      }),
    );

    expect(loadContextUsage('old')).toBeUndefined();
    expect(localStorage.getItem(key)).toBeNull();
  });

  // Regression: an entry only expired when its own thread was read again.
  test('the startup sweep removes expired and unreadable entries, keeps fresh ones', () => {
    const now = Date.now();
    const usage = { cumulativeInputTokens: 1, lastInputTokens: 1, lastOutputTokens: 1 };
    localStorage.setItem(
      'funny:contextUsage:old',
      JSON.stringify({ ...usage, savedAt: now - 8 * 24 * 60 * 60 * 1000 }),
    );
    localStorage.setItem('funny:contextUsage:broken', '{not-json');
    saveContextUsage('fresh', usage);
    localStorage.setItem('funny:other', 'kept');

    expect(sweepExpiredContextUsage(now)).toBe(2);
    expect(localStorage.getItem('funny:contextUsage:old')).toBeNull();
    expect(localStorage.getItem('funny:contextUsage:broken')).toBeNull();
    expect(loadContextUsage('fresh')).toEqual(usage);
    expect(localStorage.getItem('funny:other')).toBe('kept');
  });

  test('removeContextUsage forgets a thread', () => {
    saveContextUsage('gone', { cumulativeInputTokens: 1, lastInputTokens: 1, lastOutputTokens: 1 });
    removeContextUsage('gone');
    expect(loadContextUsage('gone')).toBeUndefined();
  });
});
