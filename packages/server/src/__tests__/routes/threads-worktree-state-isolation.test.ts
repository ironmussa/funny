/**
 * The missing-worktree routes are owner-only (openspec missing-worktree-state,
 * design D5): they create worktrees and branches on the owner's machine, so a
 * steer sharee and a stranger get 404 and no runner is asked, while the owner's
 * request reaches only the owner's own runner.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test';

process.env.RUNNER_AUTH_SECRET = 'test-secret';

import type { RunnerRequest } from '../../services/runner-ports.js';
import { resetRunnerScopeCache } from '../../services/runner-scope.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { seedProject, seedRunner, seedThread } from '../helpers/test-db.js';

const RUNNER_OWNERS: Record<string, string> = {
  'u1-general': 'user-1',
  'u2-general': 'user-2',
  'u3-general': 'user-3',
};

const tunnelFetch = mock(async (_runnerId: string, _request: RunnerRequest) => ({
  status: 200,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ state: 'restorable' }),
}));

describe('missing-worktree routes — owner only', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp({
      runnerPresence: {
        isAvailable: async () => true,
        userHasAvailableRunner: async () => true,
        userIdForRunner: async (id) => RUNNER_OWNERS[id] ?? null,
        availableRunnerCount: async () => Object.keys(RUNNER_OWNERS).length,
      },
      runnerRequests: { isAvailable: async () => true, request: tunnelFetch },
    });
  });

  beforeEach(async () => {
    t.cleanup();
    resetRunnerScopeCache();
    tunnelFetch.mockClear();
    for (const [id, userId] of Object.entries(RUNNER_OWNERS)) {
      seedRunner(t.db, { id, userId, token: `tok-${id}`, hostname: id, role: 'general' });
    }
    seedProject(t.db, { id: 'p1', userId: 'user-1', path: '/a' });
    seedThread(t.db, { id: 't1', projectId: 'p1', userId: 'user-1', title: 'Owned' });
    const { repos } = await import('../../db/repos.js');
    await repos.threadShares().createShare({
      threadId: 't1',
      sharedWithUserId: 'user-2',
      sharedByUserId: 'user-1',
      level: 'steer',
    });
  });

  afterEach(() => {
    mock.restore();
  });

  const routes = [
    ['GET', '/api/threads/t1/worktree-state'],
    ['POST', '/api/threads/t1/worktree/restore'],
    ['POST', '/api/threads/t1/worktree/continue'],
  ] as const;

  const send = (userId: string, method: 'GET' | 'POST', path: string) =>
    method === 'GET' ? t.requestAs(userId).get(path) : t.requestAs(userId).post(path, {});

  test.each(routes)('the owner reaches only their own runner: %s %s', async (method, path) => {
    const res = await send('user-1', method, path);
    expect(res.status).toBe(200);
    expect(tunnelFetch.mock.calls.map((call) => call[0])).toEqual(['u1-general']);
    expect(tunnelFetch.mock.calls[0][1].path).toBe(path);
  });

  test.each(routes)('a steer sharee gets 404, no runner asked: %s %s', async (method, path) => {
    expect((await send('user-2', method, path)).status).toBe(404);
    expect(tunnelFetch).not.toHaveBeenCalled();
  });

  test.each(routes)('a stranger gets 404, no runner asked: %s %s', async (method, path) => {
    expect((await send('user-3', method, path)).status).toBe(404);
    expect(tunnelFetch).not.toHaveBeenCalled();
  });
});
