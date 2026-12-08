import { describe, expect, test } from 'bun:test';

import { CharBudgetLru } from '@/lib/char-budget-lru';

describe('CharBudgetLru', () => {
  test('evicts the least recently used entries past the character budget', () => {
    const cache = new CharBudgetLru<string>(100, 10);
    cache.set('a', 'A', 4);
    cache.set('b', 'B', 4);
    cache.get('a'); // a is now the most recently used
    cache.set('c', 'C', 4);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe('A');
    expect(cache.get('c')).toBe('C');
    expect(cache.chars).toBe(8);
  });

  test('evicts past the entry count', () => {
    const cache = new CharBudgetLru<number>(2, 1_000);
    cache.set('a', 1, 1);
    cache.set('b', 2, 1);
    cache.set('c', 3, 1);
    expect(cache.size).toBe(2);
    expect(cache.get('a')).toBeUndefined();
  });

  test('does not keep an entry larger than the whole budget', () => {
    const cache = new CharBudgetLru<string>(10, 5);
    cache.set('small', 's', 2);
    cache.set('huge', 'h', 6);
    expect(cache.get('huge')).toBeUndefined();
    expect(cache.get('small')).toBe('s');
  });

  // Regression: a streamed message arrives cumulatively, and every version of
  // it was cached under its own text.
  test('an owner keeps one entry as its text changes', () => {
    const cache = new CharBudgetLru<string>(100, 1_000);
    cache.set('he', 'v1', 2, 'msg-1');
    cache.set('hell', 'v2', 4, 'msg-1');
    cache.set('hello', 'v3', 5, 'msg-1');
    expect(cache.size).toBe(1);
    expect(cache.chars).toBe(5);
    expect(cache.get('hello')).toBe('v3');
    expect(cache.get('he')).toBeUndefined();
  });

  test('a second owner of the same text shares the entry without taking it over', () => {
    const cache = new CharBudgetLru<string>(100, 1_000);
    cache.set('ok', 'v', 2, 'msg-1');
    cache.set('ok', 'v', 2, 'msg-2');
    cache.set('ok then', 'v', 7, 'msg-2');
    // msg-2 never owned "ok", so its next text does not drop msg-1's entry.
    expect(cache.get('ok')).toBe('v');
    cache.set('ok!', 'v', 3, 'msg-1');
    expect(cache.get('ok')).toBeUndefined();
  });
});
