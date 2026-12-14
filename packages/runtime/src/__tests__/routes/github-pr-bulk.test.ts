import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { Hono } from 'hono';

import type { HonoEnv } from '../../types/hono-env.js';

/** POST /prs-bulk: GitHub's pull request list actions (mark as, label, assign) on a selection. */

const apiFetch = vi.fn();
interface RecordedSpec {
  title: string;
  input: unknown;
}
interface RecordedOutcome {
  ok: boolean;
  effects?: unknown;
}
const recordActivity = vi.fn(async (_spec: RecordedSpec, _outcome: RecordedOutcome) => {});

mock.module('../../routes/github/helpers.js', () => ({
  githubApiFetch: (...args: unknown[]) => apiFetch(...args),
  githubRepoFor: async () => ({ owner: 'acme', repo: 'repo', token: 'tok' }),
}));
mock.module('../../services/activity-tracker.js', () => ({ recordActivity }));

const { prBulkRoutes } = await import('../../routes/github/pr-bulk.js');

function app() {
  const a = new Hono<HonoEnv>();
  a.use('*', async (c, next) => {
    c.set('userId', 'u1');
    await next();
  });
  a.route('/', prBulkRoutes);
  return a;
}

const post = (body: unknown) =>
  app().request('/prs-bulk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

/** What GitHub was asked: [path, method, body]. */
const calls = () =>
  apiFetch.mock.calls.map(([path, , init]) => [
    path,
    (init as RequestInit).method,
    JSON.parse(String((init as RequestInit).body)),
  ]);

describe('POST /prs-bulk', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    recordActivity.mockClear();
    apiFetch.mockImplementation(async (path: string) =>
      path.includes('/403')
        ? Response.json({ message: 'Resource not accessible' }, { status: 403 })
        : Response.json({}),
    );
  });

  test('closes each pull request once and records one activity', async () => {
    const res = await post({ projectId: 'p1', prNumbers: [1, 2, 2], action: { kind: 'close' } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ updated: [1, 2], failed: [] });
    expect(calls()).toEqual([
      ['/repos/acme/repo/pulls/1', 'PATCH', { state: 'closed' }],
      ['/repos/acme/repo/pulls/2', 'PATCH', { state: 'closed' }],
    ]);
    expect(recordActivity).toHaveBeenCalledTimes(1);
    const [spec, outcome] = recordActivity.mock.calls[0];
    expect(spec.title).toBe('Close 2 pull requests');
    expect(spec.input).toEqual({ action: 'pr-bulk', prNumber: undefined, repo: 'acme/repo' });
    expect(outcome.effects).toEqual([
      { effect: 'pr-closed', target: '#1' },
      { effect: 'pr-closed', target: '#2' },
    ]);
  });

  test('reopens, labels and assigns through the matching GitHub endpoints', async () => {
    await post({ projectId: 'p1', prNumbers: [5], action: { kind: 'reopen' } });
    await post({
      projectId: 'p1',
      prNumbers: [5],
      action: { kind: 'add-labels', labels: ['bug'] },
    });
    await post({
      projectId: 'p1',
      prNumbers: [5],
      action: { kind: 'add-assignees', assignees: ['octo'] },
    });
    expect(calls()).toEqual([
      ['/repos/acme/repo/pulls/5', 'PATCH', { state: 'open' }],
      ['/repos/acme/repo/issues/5/labels', 'POST', { labels: ['bug'] }],
      ['/repos/acme/repo/issues/5/assignees', 'POST', { assignees: ['octo'] }],
    ]);
  });

  test('reports a pull request GitHub refuses and still updates the others', async () => {
    const res = await post({ projectId: 'p1', prNumbers: [403, 7], action: { kind: 'close' } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      updated: [7],
      failed: [{ prNumber: 403, message: 'Resource not accessible' }],
    });
  });

  test('answers 502 when every pull request was refused', async () => {
    const res = await post({ projectId: 'p1', prNumbers: [403], action: { kind: 'close' } });
    expect(res.status).toBe(502);
    expect(recordActivity.mock.calls[0][1].ok).toBe(false);
  });

  test('refuses an unknown action without writing to GitHub', async () => {
    const res = await post({ projectId: 'p1', prNumbers: [1], action: { kind: 'merge' } });
    expect(res.status).toBe(400);
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
