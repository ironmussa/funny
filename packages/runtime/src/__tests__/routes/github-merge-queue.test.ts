import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { githubGateway } from '@funny/core/github-api';
import { stubGlobal, unstubAllGlobals } from '@funny/test-kit';
import { Hono } from 'hono';
import { ok } from 'neverthrow';

/** The Merge queue tool's routes: reading a branch's queue, and dequeuing a pull request. */

const mocks = (() => ({
  getProject: vi.fn(),
  getGithubToken: vi.fn(),
  getRemoteUrl: vi.fn(),
}))();

mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({
    projects: { getProject: mocks.getProject },
    profile: { getGithubToken: mocks.getGithubToken },
  }),
}));

const actualFunnyCoreGit = { ...(await import('@funny/core/git')) };
mock.module('@funny/core/git', () => ({
  ...actualFunnyCoreGit,
  getRemoteUrl: mocks.getRemoteUrl,
  execute: vi.fn(async () => ({ stdout: '', stderr: '', exitCode: 1 })),
}));

import { mergeQueueRoutes } from '../../routes/github/merge-queue.js';
import type { HonoEnv } from '../../types/hono-env.js';

function app() {
  const a = new Hono<HonoEnv>();
  a.use('*', async (c, next) => {
    c.set('userId', 'u-1');
    c.set('organizationId', null);
    await next();
  });
  a.route('/gh', mergeQueueRoutes);
  return a;
}

const fetchMock = vi.fn<typeof fetch>();

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** The GraphQL body of the n-th call. */
function graphqlCall(n: number): { query: string; variables: Record<string, unknown> } {
  return JSON.parse(String(fetchMock.mock.calls[n][1]?.body));
}

const ENTRY = (position: number, number: number) => ({
  position,
  state: position === 1 ? 'AWAITING_CHECKS' : 'QUEUED',
  enqueuedAt: '2026-12-14T10:00:00Z',
  estimatedTimeToMerge: 600,
  solo: false,
  enqueuer: { login: 'bob', avatarUrl: 'b.png' },
  headCommit: {
    oid: `sha${number}`,
    statusCheckRollup: {
      state: 'PENDING',
      contexts: {
        nodes: [
          {
            kind: 'CheckRun',
            name: 'lint',
            status: 'COMPLETED',
            conclusion: 'SUCCESS',
            detailsUrl: 'https://x/lint',
          },
          { kind: 'CheckRun', name: 'e2e', status: 'IN_PROGRESS', conclusion: null },
          {
            kind: 'StatusContext',
            context: 'funny/review',
            state: 'FAILURE',
            targetUrl: null,
          },
        ],
      },
    },
  },
  pullRequest: {
    number,
    title: `PR ${number}`,
    url: `https://github.com/acme/repo/pull/${number}`,
    headRefName: `feat/${number}`,
    author: { login: 'alice', avatarUrl: 'a.png' },
  },
});

beforeEach(() => {
  vi.clearAllMocks();
  githubGateway.reset();
  stubGlobal('fetch', fetchMock);
  mocks.getProject.mockResolvedValue({ id: 'p-1', userId: 'u-1', path: '/repo' });
  mocks.getRemoteUrl.mockResolvedValue(ok('https://github.com/acme/repo.git'));
  mocks.getGithubToken.mockResolvedValue('tok');
});

afterEach(() => {
  unstubAllGlobals();
});

describe('GET /merge-queue', () => {
  test('maps the entries in merge order, with their checks and estimate', async () => {
    fetchMock.mockResolvedValue(
      json({
        data: {
          repository: {
            defaultBranchRef: { name: 'master' },
            mergeQueue: {
              url: 'https://github.com/acme/repo/queue/master',
              entries: { nodes: [ENTRY(2, 8), ENTRY(1, 7), { ...ENTRY(3, 9), pullRequest: null }] },
            },
          },
        },
      }),
    );

    const res = await app().request('/gh/merge-queue?projectId=p-1');

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.branch).toBe('master');
    expect(body.enabled).toBe(true);
    expect(body.url).toBe('https://github.com/acme/repo/queue/master');
    expect(body.entries.map((e: { pr: { number: number } }) => e.pr.number)).toEqual([7, 8]);
    expect(body.entries[0]).toEqual({
      position: 1,
      state: 'awaiting_checks',
      enqueuedAt: '2026-12-14T10:00:00Z',
      estimatedSecondsToMerge: 600,
      solo: false,
      enqueuer: { login: 'bob', avatar_url: 'b.png' },
      pr: {
        number: 7,
        title: 'PR 7',
        url: 'https://github.com/acme/repo/pull/7',
        author: { login: 'alice', avatar_url: 'a.png' },
        headRefName: 'feat/7',
      },
      headSha: 'sha7',
      checksState: 'pending',
      checks: [
        { name: 'lint', state: 'success', url: 'https://x/lint' },
        { name: 'e2e', state: 'pending', url: null },
        { name: 'funny/review', state: 'failure', url: null },
      ],
    });
    const call = graphqlCall(0);
    expect(call.variables).toMatchObject({ owner: 'acme', repo: 'repo' });
    expect(call.variables.branch).toBeUndefined();
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get('authorization')).toBe(
      'Bearer tok',
    );
  });

  test('forwards a branch and reports a branch without a merge queue', async () => {
    fetchMock.mockResolvedValue(
      json({ data: { repository: { defaultBranchRef: { name: 'master' }, mergeQueue: null } } }),
    );

    const res = await app().request('/gh/merge-queue?projectId=p-1&branch=release');

    expect(await res.json()).toEqual({ branch: 'release', enabled: false, url: null, entries: [] });
    expect(graphqlCall(0).variables.branch).toBe('release');
  });

  test('answers 404 for a project the caller cannot see', async () => {
    mocks.getProject.mockResolvedValue(undefined);
    const res = await app().request('/gh/merge-queue?projectId=p-1');
    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('answers 502 with GitHub’s message when the query fails', async () => {
    fetchMock.mockResolvedValue(json({ errors: [{ message: 'Resource not accessible' }] }));
    const res = await app().request('/gh/merge-queue?projectId=p-1');
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'Resource not accessible' });
  });
});

describe('POST /merge-queue/dequeue', () => {
  const dequeue = (body: unknown) =>
    app().request('/gh/merge-queue/dequeue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  test('looks the pull request up in the project’s repository, then dequeues it', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ data: { repository: { pullRequest: { id: 'PR_node' } } } }))
      .mockResolvedValueOnce(json({ data: { dequeuePullRequest: { clientMutationId: null } } }));

    const res = await dequeue({ projectId: 'p-1', prNumber: 7 });

    expect(res.status).toBe(200);
    expect(graphqlCall(0).variables).toEqual({ owner: 'acme', repo: 'repo', number: 7 });
    const mutation = graphqlCall(1);
    expect(mutation.query).toContain('dequeuePullRequest');
    expect(mutation.variables).toEqual({ id: 'PR_node' });
  });

  test('answers 404 when the repository has no such pull request, and dequeues nothing', async () => {
    fetchMock.mockResolvedValueOnce(json({ data: { repository: { pullRequest: null } } }));
    const res = await dequeue({ projectId: 'p-1', prNumber: 99 });
    expect(res.status).toBe(404);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('refuses a body without a pull request number', async () => {
    const res = await dequeue({ projectId: 'p-1' });
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('answers 502 with GitHub’s message when the mutation is refused', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ data: { repository: { pullRequest: { id: 'PR_node' } } } }))
      .mockResolvedValueOnce(json({ errors: [{ message: 'not in the merge queue' }] }));
    const res = await dequeue({ projectId: 'p-1', prNumber: 7 });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'not in the merge queue' });
  });
});
