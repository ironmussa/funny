import { beforeEach, describe, expect, spyOn, test } from 'bun:test';

import {
  loadContextUsage,
  removeContextUsage,
  saveContextUsage,
  saveMakingRoom,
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

  const breakdown = {
    model: 'claude',
    totalTokens: 1,
    maxTokens: 2,
    percentage: 50,
    categories: [],
    mcpServers: [],
    memoryFiles: [],
    capturedAt: '2027-01-01T00:00:00.000Z',
  };

  /** `count` threads with a breakdown, `thread-0` the newest. */
  function saveThreads(count: number, now: number) {
    for (let i = 0; i < count; i++) {
      localStorage.setItem(
        `funny:contextUsage:thread-${i}`,
        JSON.stringify({
          cumulativeInputTokens: i,
          lastInputTokens: 1,
          lastOutputTokens: 1,
          breakdown,
          savedAt: now - i * 1000,
        }),
      );
    }
  }

  // Regression: a breakdown per thread of the week filled the browser's 5 MB.
  test('the startup sweep keeps the breakdown of the newest threads only', () => {
    const now = Date.now();
    saveThreads(60, now);

    expect(sweepExpiredContextUsage(now)).toBe(0);
    expect(loadContextUsage('thread-49')?.breakdown).toEqual(breakdown);
    expect(loadContextUsage('thread-50')).toEqual({
      cumulativeInputTokens: 50,
      lastInputTokens: 1,
      lastOutputTokens: 1,
    });
  });

  function usedCharacters(): number {
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!);
    return keys.reduce((sum, key) => sum + key.length + localStorage.getItem(key)!.length, 0);
  }

  /** A storage that holds `limit` characters, as the browser's quota does. */
  function limitStorage(limit: number) {
    const original = Storage.prototype.setItem;
    return spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      let used = key.length + value.length;
      for (let i = 0; i < this.length; i++) {
        const other = this.key(i)!;
        if (other !== key) used += other.length + this.getItem(other)!.length;
      }
      if (used > limit) throw new DOMException('full', 'QuotaExceededError');
      original.call(this, key, value);
    });
  }

  test('a full storage makes room and saves', () => {
    saveThreads(20, Date.now());
    const quota = limitStorage(usedCharacters());
    try {
      saveContextUsage('new', {
        cumulativeInputTokens: 7,
        lastInputTokens: 1,
        lastOutputTokens: 1,
        breakdown,
      });
      expect(loadContextUsage('new')?.breakdown).toEqual(breakdown);
      expect(loadContextUsage('thread-0')?.breakdown).toEqual(breakdown);
      expect(loadContextUsage('thread-19')).toMatchObject({ cumulativeInputTokens: 19 });
      expect(loadContextUsage('thread-19')?.breakdown).toBeUndefined();
    } finally {
      quota.mockRestore();
    }
  });

  test('a storage full of other data refuses the value without breaking the save', () => {
    localStorage.setItem('funny:other', 'x'.repeat(500));
    const quota = limitStorage(500);
    try {
      expect(() => saveMakingRoom('funny:key', 'value')).toThrow('full');
      saveContextUsage('new', {
        cumulativeInputTokens: 1,
        lastInputTokens: 1,
        lastOutputTokens: 1,
      });
      expect(loadContextUsage('new')).toBeUndefined();
      expect(localStorage.getItem('funny:other')).toHaveLength(500);
    } finally {
      quota.mockRestore();
    }
  });
});
