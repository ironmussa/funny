import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { Hono } from 'hono';

import type { HonoEnv } from '../../types/hono-env.js';

const mockFetchIssue = vi.fn();
const actualHelpers = await import('../../routes/github/helpers.js');

mock.module('../../routes/github/helpers.js', () => ({
  ...actualHelpers,
  githubRepoFor: async () => ({ owner: 'o', repo: 'r', token: 'tok' }),
  fetchIssue: (...args: unknown[]) => mockFetchIssue(...args),
}));

const { issueRoutes, itemSummary } = await import('../../routes/github/issues.js');

const raw = {
  number: 7,
  title: 'Fix the graph',
  state: 'closed' as const,
  html_url: 'https://github.com/o/r/issues/7',
};

describe('itemSummary', () => {
  test('tells an issue from a pull request', () => {
    expect(itemSummary(raw)).toMatchObject({ kind: 'issue', state: 'closed' });
    expect(itemSummary({ ...raw, pull_request: { merged_at: null } })).toMatchObject({
      kind: 'pr',
      state: 'closed',
    });
  });

  test('a merged pull request is merged, not closed', () => {
    expect(
      itemSummary({ ...raw, pull_request: { merged_at: '2026-12-24T00:00:00Z' } }),
    ).toMatchObject({ kind: 'pr', state: 'merged' });
  });
});

describe('GET /item', () => {
  beforeEach(() => {
    mockFetchIssue.mockReset();
  });

  test('caches item summaries for 5 minutes via fetchIssue read policy', async () => {
    mockFetchIssue.mockResolvedValueOnce(
      new Response(JSON.stringify(raw), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const app = new Hono<HonoEnv>();
    app.route('/', issueRoutes);

    const res = await app.request('/item?projectId=p1&number=7');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      kind: 'issue',
      number: 7,
      title: 'Fix the graph',
      state: 'closed',
      url: 'https://github.com/o/r/issues/7',
    });
    expect(mockFetchIssue).toHaveBeenCalledWith({ owner: 'o', repo: 'r', token: 'tok' }, 7, {
      freshMs: 5 * 60_000,
      negativeMs: 5 * 60_000,
    });
  });
});
