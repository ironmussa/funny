import { describe, expect, test } from 'bun:test';

import { okAsync } from 'neverthrow';

import { createEtagCache, createRepoGithub } from '../github-app/index.js';
import { fakeFetch } from './helpers/test-helpers.js';

/** A GitHub whose repository answers with ETag `"v1"`, and 304 to a request that names it. */
function github() {
  const seen: Array<{ token: string; ifNoneMatch: string | null }> = [];
  const fetchImpl = fakeFetch(async (_url, init) => {
    const headers = new Headers(init?.headers);
    const ifNoneMatch = headers.get('if-none-match');
    seen.push({ token: headers.get('authorization') ?? '', ifNoneMatch });
    if (ifNoneMatch === '"v1"') return new Response(null, { status: 304 });
    return new Response(JSON.stringify({ full_name: 'o/r' }), {
      status: 200,
      headers: { etag: '"v1"', 'content-type': 'application/json' },
    });
  });
  return { fetchImpl, seen };
}

describe('conditional GETs', () => {
  test('a second read of an unchanged answer is a 304, answered from the cache', async () => {
    const { fetchImpl, seen } = github();
    const gh = createRepoGithub({
      tokenFor: () => okAsync('tok'),
      fetch: fetchImpl,
      etags: createEtagCache(),
    });

    const first = await gh.json<{ full_name: string }>('o/r', 'GET', '/repos/o/r');
    const second = await gh.json<{ full_name: string }>('o/r', 'GET', '/repos/o/r');

    expect(first._unsafeUnwrap()).toEqual({ full_name: 'o/r' });
    expect(second._unsafeUnwrap()).toEqual({ full_name: 'o/r' });
    expect(seen.map((s) => s.ifNoneMatch)).toEqual([null, '"v1"']);
  });

  test("an answer read with one token is never given to another token's request", async () => {
    const { fetchImpl, seen } = github();
    const etags = createEtagCache();
    const asA = createRepoGithub({ tokenFor: () => okAsync('a'), fetch: fetchImpl, etags });
    const asB = createRepoGithub({ tokenFor: () => okAsync('b'), fetch: fetchImpl, etags });

    await asA.json('o/r', 'GET', '/repos/o/r');
    await asB.json('o/r', 'GET', '/repos/o/r');

    expect(seen).toEqual([
      { token: 'token a', ifNoneMatch: null },
      { token: 'token b', ifNoneMatch: null },
    ]);
  });

  test('a write is never conditional', async () => {
    const { fetchImpl, seen } = github();
    const gh = createRepoGithub({
      tokenFor: () => okAsync('tok'),
      fetch: fetchImpl,
      etags: createEtagCache(),
    });

    await gh.json('o/r', 'GET', '/repos/o/r');
    await gh.json('o/r', 'POST', '/repos/o/r', { name: 'x' });

    expect(seen.map((s) => s.ifNoneMatch)).toEqual([null, null]);
  });
});

describe('createEtagCache', () => {
  test('drops the least recently used answer past its size', () => {
    const cache = createEtagCache(2);
    const answer = (etag: string) => ({ etag, status: 200, body: '{}', contentType: null });
    cache.set('a', answer('1'));
    cache.set('b', answer('2'));
    cache.get('a');
    cache.set('c', answer('3'));

    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')?.etag).toBe('1');
    expect(cache.get('c')?.etag).toBe('3');
  });

  test('keeps no answer larger than its body limit', () => {
    const cache = createEtagCache(10, 4);
    cache.set('log', { etag: '1', status: 200, body: 'a long log', contentType: null });
    expect(cache.get('log')).toBeUndefined();
  });
});
