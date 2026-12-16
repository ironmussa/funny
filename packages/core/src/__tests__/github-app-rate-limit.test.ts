import { describe, expect, test } from 'bun:test';

import { okAsync } from 'neverthrow';

import { createRepoGithub, rateLimitRefusal } from '../github-app/index.js';
import { fakeFetch } from './helpers/test-helpers.js';

function githubAnswering(response: () => Response) {
  return createRepoGithub({
    tokenFor: () => okAsync('tok'),
    fetch: fakeFetch(async () => response()),
  });
}

describe("a refusal for GitHub's API rate limit", () => {
  test('a used-up primary limit names the limit and when it resets', async () => {
    const gh = githubAnswering(
      () =>
        new Response(
          JSON.stringify({ message: 'API rate limit exceeded for installation ID 1.' }),
          {
            status: 403,
            headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1797393650' },
          },
        ),
    );
    const error = (await gh.json('o/r', 'GET', '/repos/o/r'))._unsafeUnwrapErr();
    expect(error.status).toBe(403);
    expect(error.message).toContain("GitHub's API rate limit for this repository is used up");
    expect(error.message).toContain('GET /repos/o/r');
    expect(error.rateLimitResetAt).toBe(new Date(1797393650 * 1000).toISOString());
    expect(error.message).toContain(`resets at ${error.rateLimitResetAt!.slice(11, 16)} UTC`);
  });

  test('a secondary limit is told by its body and resets after retry-after', () => {
    const limited = rateLimitRefusal(
      403,
      new Headers({ 'retry-after': '60' }),
      'You have exceeded a secondary rate limit.',
      () => 0,
    );
    expect(limited).toEqual({ resetAt: new Date(60_000).toISOString() });
  });

  test('a 403 that is not a rate limit keeps the plain message', async () => {
    const gh = githubAnswering(
      () =>
        new Response(JSON.stringify({ message: 'Resource not accessible by integration' }), {
          status: 403,
          headers: { 'x-ratelimit-remaining': '4000' },
        }),
    );
    const error = (await gh.json('o/r', 'GET', '/repos/o/r'))._unsafeUnwrapErr();
    expect(error.message).toBe('GitHub answered 403 to GET /repos/o/r');
    expect(error.detail).toBe('Resource not accessible by integration');
    expect(error.rateLimitResetAt).toBeUndefined();
  });
});
