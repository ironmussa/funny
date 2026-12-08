import { describe, expect, test } from 'bun:test';

import {
  forgetSerialization,
  rememberSerialization,
  type SerializationCache,
} from '../../services/pty-backend-headless.js';

function emptyCache(): SerializationCache {
  return { cachedSerialization: null, dirty: true, cacheTimer: null };
}

describe('headless terminal serialization cache', () => {
  test('drops the serialized copy once the terminal stays quiet', async () => {
    const cache = emptyCache();
    rememberSerialization(cache, 'state', 10);
    expect(cache.cachedSerialization).toBe('state');
    expect(cache.dirty).toBe(false);

    await Bun.sleep(30);
    expect(cache.cachedSerialization).toBeNull();
    expect(cache.dirty).toBe(true);
    expect(cache.cacheTimer).toBeNull();
  });

  test('a newer serialization restarts the window', async () => {
    const cache = emptyCache();
    rememberSerialization(cache, 'old', 10);
    rememberSerialization(cache, 'new', 1_000);
    await Bun.sleep(30);
    expect(cache.cachedSerialization).toBe('new');
    forgetSerialization(cache);
  });

  test('forgetting clears the timer and the copy', () => {
    const cache = emptyCache();
    rememberSerialization(cache, 'state', 1_000);
    forgetSerialization(cache);
    expect(cache).toEqual({ cachedSerialization: null, dirty: true, cacheTimer: null });
  });
});
