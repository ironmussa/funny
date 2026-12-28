import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { ACTIVITY_KINDS } from '@funny/shared/activities';
import { Hono } from 'hono';

import type { HonoEnv } from '../../types/hono-env.js';

/** POST /issues-bulk: GitHub's issue list actions (mark as, label, assign) on a selection. */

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

const { issueBulkRoutes } = await import('../../routes/github/issue-bulk.js');

function app() {
  const a = new Hono<HonoEnv>();
  a.use('*', async (c, next) => {
    c.set('userId', 'u1');
    await next();
  });
  a.route('/', issueBulkRoutes);
  return a;
}

const post = (body: unknown) =>
  app().request('/issues-bulk', {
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

describe('POST /issues-bulk', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    recordActivity.mockClear();
    apiFetch.mockImplementation(async (path: string) =>
      path.includes('/403')
        ? Response.json({ message: 'Resource not accessible' }, { status: 403 })
        : Response.json({}),
    );
  });

  test('closes each issue once with the reason and records one activity', async () => {
    const res = await post({
      projectId: 'p1',
      issueNumbers: [1, 2, 2],
      action: { kind: 'close', reason: 'not_planned' },
    });
    expect(await res.json()).toEqual({ updated: [1, 2], failed: [] });
    const body = { state: 'closed', state_reason: 'not_planned' };
    expect(calls()).toEqual([
      ['/repos/acme/repo/issues/1', 'PATCH', body],
      ['/repos/acme/repo/issues/2', 'PATCH', body],
    ]);
    expect(recordActivity).toHaveBeenCalledTimes(1);
    const [spec, outcome] = recordActivity.mock.calls[0];
    expect(spec.title).toBe('Close 2 issues as not planned');
    expect(ACTIVITY_KINDS['github.write'].input.safeParse(spec.input).success).toBe(true);
    expect(outcome.effects).toEqual([
      { effect: 'issue-closed', target: '#1' },
      { effect: 'issue-closed', target: '#2' },
    ]);
  });

  test.each([
    [{ kind: 'reopen' }, '/repos/acme/repo/issues/5', 'PATCH', { state: 'open' }],
    [
      { kind: 'add-labels', labels: ['bug'] },
      '/repos/acme/repo/issues/5/labels',
      'POST',
      { labels: ['bug'] },
    ],
    [
      { kind: 'add-assignees', assignees: ['octo'] },
      '/repos/acme/repo/issues/5/assignees',
      'POST',
      { assignees: ['octo'] },
    ],
  ])('%o goes to its GitHub endpoint', async (action, path, method, body) => {
    await post({ projectId: 'p1', issueNumbers: [5], action });
    expect(calls()).toEqual([[path, method, body]]);
  });

  test('reports an issue GitHub refuses, and answers 502 when it refuses all', async () => {
    const action = { kind: 'reopen' };
    const some = await post({ projectId: 'p1', issueNumbers: [403, 7], action });
    expect(some.status).toBe(200);
    expect(await some.json()).toEqual({
      updated: [7],
      failed: [{ issueNumber: 403, message: 'Resource not accessible' }],
    });
    expect((await post({ projectId: 'p1', issueNumbers: [403], action })).status).toBe(502);
  });

  test('refuses a close without a reason, without writing to GitHub', async () => {
    const res = await post({ projectId: 'p1', issueNumbers: [1], action: { kind: 'close' } });
    expect(res.status).toBe(400);
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
