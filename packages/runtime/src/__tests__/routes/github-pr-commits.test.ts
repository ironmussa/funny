/**
 * The commit list of a pull request carries every author (co-authors too) and
 * the checks of each commit, and is still answered when GitHub refuses those.
 */
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { PRCommit } from '@funny/shared';
import { stubGlobal, unstubAllGlobals } from '@funny/test-kit';
import { Hono } from 'hono';
import { ok } from 'neverthrow';

mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({
    projects: { getProject: async () => ({ id: 'p-1', userId: 'owner-1', path: '/repo' }) },
    profile: { getGithubToken: async () => 'token' },
  }),
}));
const actualGit = { ...(await import('@funny/core/git')) };
mock.module('@funny/core/git', () => ({
  ...actualGit,
  getRemoteUrl: async () => ok('https://github.com/acme/commits.git'),
}));

import { mapCommitExtras, type PRCommitNode } from '../../routes/github/pr-commits-graphql.js';
import { prFileRoutes } from '../../routes/github/pr-files.js';
import type { HonoEnv } from '../../types/hono-env.js';

const node = (overrides: Partial<PRCommitNode> = {}): PRCommitNode => ({
  oid: 'aaa',
  authors: {
    nodes: [
      { name: 'Luis', avatarUrl: 'https://avatars/luis', user: { login: 'luis11011' } },
      { name: 'Claude Opus', avatarUrl: 'https://avatars/claude', user: { login: 'claude' } },
    ],
  },
  statusCheckRollup: {
    state: 'SUCCESS',
    contexts: {
      totalCount: 9,
      checkRunCountsByState: [
        { state: 'SUCCESS', count: 6 },
        { state: 'SKIPPED', count: 2 },
      ],
      statusContextCountsByState: [{ state: 'SUCCESS', count: 1 }],
    },
  },
  ...overrides,
});

describe('mapCommitExtras', () => {
  test('names every author and leaves skipped checks out of the passed ones', () => {
    expect(mapCommitExtras(node())).toEqual({
      authors: [
        { name: 'luis11011', avatar_url: 'https://avatars/luis' },
        { name: 'claude', avatar_url: 'https://avatars/claude' },
      ],
      checks: { state: 'passed', passed: 7, total: 9 },
    });
  });

  test('an author without an account keeps the git name; a commit without checks has none', () => {
    const extras = mapCommitExtras(
      node({
        authors: { nodes: [{ name: 'Ann', avatarUrl: 'https://avatars/ann', user: null }] },
        statusCheckRollup: null,
      }),
    );
    expect(extras).toEqual({
      authors: [{ name: 'Ann', avatar_url: 'https://avatars/ann' }],
      checks: null,
    });
  });
});

describe('GET /pr-commits', () => {
  let graphql: () => Response;
  /** One per test: the GitHub gateway keeps the answers about a pull request. */
  let prNumber = 0;
  const app = new Hono<HonoEnv>();
  app.use('*', async (c, next) => {
    c.set('userId', 'owner-1');
    c.set('organizationId', null);
    await next();
  });
  app.route('/gh', prFileRoutes);

  const list = async (): Promise<PRCommit[]> => {
    const res = await app.request(`/gh/pr-commits?projectId=p-1&prNumber=${prNumber}`);
    expect(res.status).toBe(200);
    return (await res.json()).commits;
  };

  beforeEach(() => {
    prNumber += 1;
    stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) =>
        String(url).endsWith('/graphql')
          ? graphql()
          : Response.json([
              {
                sha: 'aaa',
                commit: { message: 'feat: a', committer: { date: '2026-12-23T10:00:00Z' } },
                author: { login: 'luis11011', avatar_url: 'https://avatars/luis' },
              },
            ]),
      ),
    );
  });
  afterEach(() => unstubAllGlobals());

  test('adds the authors and checks to each commit', async () => {
    const commits = {
      pageInfo: { hasNextPage: false, endCursor: null },
      nodes: [{ commit: node() }],
    };
    graphql = () => Response.json({ data: { repository: { pullRequest: { commits } } } });
    const [commit] = await list();
    expect(commit.message).toBe('feat: a');
    expect(commit.authors?.map((author) => author.name)).toEqual(['luis11011', 'claude']);
    expect(commit.checks).toEqual({ state: 'passed', passed: 7, total: 9 });
  });

  test('still lists the commits when the token may not read them', async () => {
    graphql = () => Response.json({ errors: [{ message: 'Resource not accessible' }] });
    const [commit] = await list();
    expect(commit).toMatchObject({ sha: 'aaa', author: { login: 'luis11011' } });
    expect(commit.checks).toBeUndefined();
  });
});
