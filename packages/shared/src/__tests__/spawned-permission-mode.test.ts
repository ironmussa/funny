import { describe, expect, test } from 'bun:test';

import { spawnedPermissionMode } from '../models.js';

describe('spawnedPermissionMode', () => {
  test.each([
    // own (project default), parent, expected
    [null, 'confirmEdit', 'confirmEdit'],
    ['autoEdit', 'auto', 'auto'],
    ['auto', 'plan', 'plan'],
    ['confirmEdit', 'autoEdit', 'confirmEdit'],
    ['ask', 'confirmEdit', 'ask'],
    [null, null, 'autoEdit'],
    [undefined, 'unknown', 'autoEdit'],
  ])('own %p under parent %p gives %p', (own, parent, expected) => {
    expect(String(spawnedPermissionMode(own, parent))).toBe(expected);
  });
});
