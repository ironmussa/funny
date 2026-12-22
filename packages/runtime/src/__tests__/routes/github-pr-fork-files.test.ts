import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { stubGlobal, unstubAllGlobals } from '@funny/test-kit';
import { Hono } from 'hono';
import { ok } from 'neverthrow';

mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({
    projects: { getProject: async () => ({ id: 'p-1', userId: 'owner-1', path: '/repo' }) },
    profile: { getGithubToken: async () => 'token' },
  }),
}));
mock.module('../../services/github-write-activity.js', () => ({
  recordedGithubWrite: (_activity: { title: string }, write: () => Promise<Response>) => write(),
}));
const actualGit = { ...(await import('@funny/core/git')) };
mock.module('@funny/core/git', () => ({
  ...actualGit,
  getRemoteUrl: async () => ok('https://github.com/acme/repo.git'),
}));

import { prFileRoutes } from '../../routes/github/pr-files.js';
import type { HonoEnv } from '../../types/hono-env.js';

/** A fork's pull request whose branch has the name of a branch of the project's repository. */
const pullRequest = (headRepo: string | null) => ({
  base: { ref: 'main', repo: { full_name: 'acme/repo' } },
  head: { ref: 'release', sha: 'f00d', repo: headRepo ? { full_name: headRepo } : null },
});

describe('the files of a pull request from a fork', () => {
  const calls: { method: string; url: string }[] = [];
  let head: string | null;
  /** One per test: the GitHub gateway keeps the answer about a pull request. */
  let prNumber = 0;
  const app = new Hono<HonoEnv>();
  app.use('*', async (c, next) => {
    c.set('userId', 'owner-1');
    c.set('organizationId', null);
    await next();
  });
  app.route('/gh', prFileRoutes);

  const revert = () =>
    app.request('/gh/pr-revert-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: 'p-1', prNumber, filePath: 'a.txt' }),
    });
  const writes = () => calls.filter((call) => call.method !== 'GET');

  beforeEach(() => {
    calls.length = 0;
    prNumber += 1;
    stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        calls.push({ method: init?.method ?? 'GET', url: String(url) });
        if (String(url).endsWith(`/pulls/${prNumber}`)) return Response.json(pullRequest(head));
        return Response.json({ sha: 'blob', content: 'YQ==' });
      }),
    );
  });
  afterEach(() => unstubAllGlobals());

  test.each(['mallory/repo', null])(
    'a revert writes nothing in the project repository (head repository: %s)',
    async (repo) => {
      head = repo;
      const res = await revert();
      expect(res.status).toBe(409);
      expect(writes()).toEqual([]);
    },
  );

  test('a revert in a pull request of the repository itself still writes its branch', async () => {
    head = 'acme/repo';
    expect((await revert()).status).toBe(200);
    expect(writes()).toHaveLength(1);
  });

  test('the head side is read by its commit, not by its branch name', async () => {
    head = 'mallory/repo';
    await app.request(`/gh/pr-file-content?projectId=p-1&prNumber=${prNumber}&filePath=a.txt`);
    expect(calls.map((call) => new URL(call.url).searchParams.get('ref'))).toEqual([
      null,
      'main',
      'f00d',
    ]);
  });
});
