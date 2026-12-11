import { describe, expect, test } from 'bun:test';

import { trimNativeHeap } from '../../services/native-memory.js';

describe('trimNativeHeap', () => {
  // What it frees depends on glibc's arenas, which a test cannot set up
  // reliably; it must only never fail where there is no glibc to call.
  test('never throws and answers a boolean, on every platform', () => {
    expect(typeof trimNativeHeap()).toBe('boolean');
    expect(typeof trimNativeHeap()).toBe('boolean');
  });
});
