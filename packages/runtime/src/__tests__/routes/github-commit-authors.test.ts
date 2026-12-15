import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { Hono } from 'hono';
import { okAsync } from 'neverthrow';

import type { HonoEnv } from '../../types/hono-env.js';

const getRemoteUrlMock = vi.fn();
const githubApiFetchMock = vi.fn();
const requireAccessibleProjectMock = vi.fn();
const resolveGithubTokenMock = vi.fn();

mock.module('@funny/core/git', () => ({
  getRemoteUrl: getRemoteUrlMock,
}));

mock.module('../../routes/github/helpers.js', () => ({
  GITHUB_API: 'https://api.github.com',
  fetchAllPages: vi.fn(),
  githubApiFetch: githubApiFetchMock,
  githubPrFor: vi.fn(),
  githubRepoFor: vi.fn(),
  parseGithubOwnerRepo: (url: string) => {
    const m = url.match(/github\.com[:/]([^/]+)\/([^/.]+)/);
    return m ? { owner: m[1], repo: m[2] } : null;
  },
  requireAccessibleProject: requireAccessibleProjectMock,
  resolveGithubToken: resolveGithubTokenMock,
}));

import { prFileRoutes, resetCommitAuthorsCacheForTests } from '../../routes/github/pr-files.js';

function createApp() {
  const app = new Hono<HonoEnv>();
  app.use('*', async (c, next) => {
    c.set('userId', 'user-1');
    await next();
  });
  app.route('/', prFileRoutes);
  return app;
}

const SAMPLE_COMMITS = [
  { sha: 'abc1234', author: { login: 'octocat', avatar_url: 'https://avatars/octocat.png' } },
];

describe('GET /commit-authors caching', () => {
  beforeEach(() => {
    resetCommitAuthorsCacheForTests();
    getRemoteUrlMock.mockReset();
    githubApiFetchMock.mockReset();
    requireAccessibleProjectMock.mockReset();
    resolveGithubTokenMock.mockReset();

    requireAccessibleProjectMock.mockResolvedValue({ id: 'p1', path: '/repo' });
    getRemoteUrlMock.mockReturnValue(okAsync('https://github.com/owner/repo.git'));
    resolveGithubTokenMock.mockResolvedValue({ token: 'gho_test' });
    githubApiFetchMock.mockImplementation(
      async () =>
        new Response(JSON.stringify(SAMPLE_COMMITS), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('caches commit authors and avoids repeated git/GitHub calls', async () => {
    const app = createApp();

    const first = await app.request('/commit-authors?projectId=p1&sha=abcdef1');
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({
      authors: [{ sha: 'abc1234', login: 'octocat', avatar_url: 'https://avatars/octocat.png' }],
    });

    const second = await app.request('/commit-authors?projectId=p1&sha=abcdef1');
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({
      authors: [{ sha: 'abc1234', login: 'octocat', avatar_url: 'https://avatars/octocat.png' }],
    });

    expect(getRemoteUrlMock).toHaveBeenCalledTimes(1);
    expect(githubApiFetchMock).toHaveBeenCalledTimes(1);
  });

  test('deduplicates concurrent in-flight requests for the same key', async () => {
    let resolveFetch: ((res: Response) => void) | undefined;
    githubApiFetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((r) => {
          resolveFetch = r;
        }),
    );

    const app = createApp();
    const p1 = app.request('/commit-authors?projectId=p1&page=1');
    const p2 = app.request('/commit-authors?projectId=p1&page=1');

    // Let both requests reach githubApiFetchMock
    for (let i = 0; i < 10 && !resolveFetch; i++) {
      await Promise.resolve();
    }
    expect(resolveFetch).toBeDefined();
    resolveFetch!(new Response(JSON.stringify(SAMPLE_COMMITS), { status: 200 }));

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(githubApiFetchMock).toHaveBeenCalledTimes(1);
  });

  test('does not cache failed GitHub responses', async () => {
    githubApiFetchMock
      .mockResolvedValueOnce(new Response('rate limited', { status: 403 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(SAMPLE_COMMITS), { status: 200 }));

    const app = createApp();
    const first = await app.request('/commit-authors?projectId=p1');
    expect(await first.json()).toEqual({ authors: [] });

    const second = await app.request('/commit-authors?projectId=p1');
    expect(await second.json()).toEqual({
      authors: [{ sha: 'abc1234', login: 'octocat', avatar_url: 'https://avatars/octocat.png' }],
    });
    expect(githubApiFetchMock).toHaveBeenCalledTimes(2);
  });

  test('keeps hex SHA entries fresh longer than unpinned HEAD queries', async () => {
    vi.useFakeTimers();
    const app = createApp();

    await app.request('/commit-authors?projectId=p1');
    await app.request('/commit-authors?projectId=p1&sha=abcdef1234');
    expect(githubApiFetchMock).toHaveBeenCalledTimes(2);

    // After 6 minutes: unpinned expires (5 min TTL), SHA is still cached (30 min TTL)
    vi.advanceTimersByTime(6 * 60_000);
    await app.request('/commit-authors?projectId=p1');
    await app.request('/commit-authors?projectId=p1&sha=abcdef1234');
    expect(githubApiFetchMock).toHaveBeenCalledTimes(3);
  });
});
