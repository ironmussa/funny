import { describe, expect, test } from 'bun:test';

import { githubRouteOf, instrumentGithubFetch } from '../../lib/github-fetch-telemetry.js';

describe('githubRouteOf', () => {
  test.each([
    ['https://api.github.com/repos/o/r', '/repos/:repo'],
    ['https://api.github.com/repos/o/r/pulls/12/files?page=2', '/repos/:repo/pulls/:n/files'],
    [
      'https://api.github.com/repos/o/r/contents/.funny/flows/a.yml?ref=main',
      '/repos/:repo/contents/:path',
    ],
    [
      'https://api.github.com/repos/o/r/commits/0123456789abcdef0123456789abcdef01234567/check-runs',
      '/repos/:repo/commits/:sha/check-runs',
    ],
    ['https://api.github.com/repos/o/r/compare/main...feature/x', '/repos/:repo/compare/:range'],
    [
      'https://api.github.com/app/installations/42/access_tokens',
      '/app/installations/:n/access_tokens',
    ],
  ])('%s → %s', (url, route) => {
    expect(githubRouteOf(url)).toBe(route);
  });
});

describe('instrumentGithubFetch', () => {
  test('passes the call and its body through unchanged', async () => {
    const seen: Array<{ url: string; body: unknown }> = [];
    const inner = Object.assign(
      async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        seen.push({ url: String(input), body: init?.body });
        return new Response('{}', { status: 201, headers: { 'x-ratelimit-remaining': '12' } });
      },
      { preconnect: fetch.preconnect },
    );
    const res = await instrumentGithubFetch(inner)('https://api.github.com/repos/o/r/issues', {
      method: 'POST',
      body: '{"title":"t"}',
    });
    expect(res.status).toBe(201);
    expect(seen).toEqual([
      { url: 'https://api.github.com/repos/o/r/issues', body: '{"title":"t"}' },
    ]);
  });
});
