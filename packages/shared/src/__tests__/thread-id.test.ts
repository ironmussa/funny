import { describe, expect, test } from 'bun:test';

import { isThreadId, newThreadId } from '../thread-id.js';

describe('newThreadId', () => {
  test('makes 21 URL-safe characters', () => {
    for (let i = 0; i < 200; i++) {
      const id = newThreadId();
      expect(id).toMatch(/^[A-Za-z0-9_-]{21}$/);
      expect(isThreadId(id)).toBe(true);
    }
  });

  test('does not repeat', () => {
    const ids = new Set(Array.from({ length: 1000 }, () => newThreadId()));
    expect(ids.size).toBe(1000);
  });
});

describe('isThreadId', () => {
  test('accepts the documented example', () => {
    expect(isThreadId('V1StGXR8_Z5jdHi6B-myT')).toBe(true);
  });

  test.each([
    ['path traversal', '../etc'],
    ['20 characters', 'V1StGXR8_Z5jdHi6B-my'],
    ['22 characters', 'V1StGXR8_Z5jdHi6B-myTx'],
    ['a slash inside', 'V1StGXR8_Z5jdHi6B/myT'],
    ['a dot inside', 'V1StGXR8_Z5jdHi6B.myT'],
    ['empty', ''],
  ])('rejects %s', (_label, value) => {
    expect(isThreadId(value)).toBe(false);
  });

  test('rejects non-strings', () => {
    expect(isThreadId(undefined)).toBe(false);
    expect(isThreadId(42)).toBe(false);
    expect(isThreadId(null)).toBe(false);
  });
});
