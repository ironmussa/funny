import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { notFound } from '@funny/shared/errors';
import { Hono } from 'hono';
import { ok, err } from 'neverthrow';

const mocks = (() => ({
  requireThread: vi.fn(),
  requireProject: vi.fn(),
  resolveGithubToken: vi.fn(),
  checkout: vi.fn(),
  updateThread: vi.fn(),
  isSandboxRunner: vi.fn(() => false),
  prepareSandboxGithub: vi.fn(),
  backup: vi.fn(),
  announceRestoredWork: vi.fn(),
}))();

mock.module('../../utils/route-helpers.js', () => ({
  requireThread: mocks.requireThread,
  requireProject: mocks.requireProject,
}));
mock.module('../../routes/github/helpers.js', () => ({
  resolveGithubToken: mocks.resolveGithubToken,
}));
mock.module('../../services/sandbox-checkout.js', () => ({
  checkoutProjectIntoSandbox: mocks.checkout,
}));
mock.module('../../services/thread-manager.js', () => ({
  updateThread: mocks.updateThread,
}));
mock.module('../../services/sandbox-runner.js', () => ({ isSandboxRunner: mocks.isSandboxRunner }));
mock.module('../../services/sandbox-github-auth.js', () => ({
  prepareSandboxGithub: mocks.prepareSandboxGithub,
}));
mock.module('../../services/sandbox-backup.js', () => ({
  sandboxBackups: { backup: mocks.backup },
  announceRestoredWork: mocks.announceRestoredWork,
}));

const { sandboxCheckoutRoutes } = await import('../../routes/sandbox-checkout.js');
import type { HonoEnv } from '../../types/hono-env.js';

const PROJECT_PATH = '/home/funny/work/repo';
const REPO = 'https://github.com/ironmussa/funny.git';

function makeApp() {
  const app = new Hono<HonoEnv>();
  app.use('*', async (c, next) => {
    c.set('userId', 'user-1');
    c.set('organizationId', null);
    await next();
  });
  app.route('/api/threads', sandboxCheckoutRoutes);
  return app;
}

const post = (body: unknown) =>
  makeApp().request('/api/threads/t-1/sandbox/checkout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('POST /api/threads/:id/sandbox/checkout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireThread.mockResolvedValue(ok({ id: 't-1', projectId: 'p-1' }));
    mocks.requireProject.mockResolvedValue(ok({ id: 'p-1', path: PROJECT_PATH }));
    mocks.resolveGithubToken.mockResolvedValue({ token: 'gh-token' });
    mocks.checkout.mockResolvedValue(ok({ path: PROJECT_PATH, cloned: true, branch: 'main' }));
  });

  test("on a sandbox runner it clones with the thread's App token, never the owner's PAT", async () => {
    mocks.isSandboxRunner.mockReturnValue(true);
    mocks.prepareSandboxGithub.mockResolvedValue({
      token: 'ghs_app',
      expiresAt: '2026-11-10T13:00:00Z',
      repo: 'ironmussa/funny',
    });
    const res = await post({ path: PROJECT_PATH, repoUrl: REPO });
    expect(res.status).toBe(200);
    expect(mocks.prepareSandboxGithub).toHaveBeenCalledWith('t-1');
    expect(mocks.resolveGithubToken).not.toHaveBeenCalled();
    expect(mocks.checkout).toHaveBeenCalledWith(expect.objectContaining({ token: 'ghs_app' }));
    mocks.isSandboxRunner.mockReturnValue(false);
  });

  test('rejects a body with unknown fields', async () => {
    const res = await post({ path: PROJECT_PATH, repoUrl: REPO, extra: 1 });
    expect(res.status).toBe(400);
    expect(mocks.checkout).not.toHaveBeenCalled();
  });

  test('propagates a missing thread', async () => {
    mocks.requireThread.mockResolvedValue(err(notFound('Thread not found')));
    const res = await post({ path: PROJECT_PATH, repoUrl: REPO });
    expect(res.status).toBe(404);
    expect(mocks.checkout).not.toHaveBeenCalled();
  });

  test('rejects scratch threads, which have no repository', async () => {
    mocks.requireThread.mockResolvedValue(ok({ id: 't-1', projectId: null }));
    const res = await post({ path: PROJECT_PATH, repoUrl: REPO });
    expect(res.status).toBe(400);
    expect(mocks.checkout).not.toHaveBeenCalled();
  });

  test('refuses to check out anywhere but the project path', async () => {
    const res = await post({ path: '/home/funny/.ssh', repoUrl: REPO });
    expect(res.status).toBe(403);
    expect(mocks.checkout).not.toHaveBeenCalled();
  });

  test('clones into the project path with the owner token', async () => {
    const res = await post({ path: PROJECT_PATH, repoUrl: REPO });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ path: PROJECT_PATH, cloned: true, branch: 'main' });
    expect(mocks.requireThread).toHaveBeenCalledWith('t-1', 'user-1');
    expect(mocks.checkout).toHaveBeenCalledWith({
      path: PROJECT_PATH,
      repoUrl: REPO,
      token: 'gh-token',
    });
  });

  test('passes a null token when the owner has no GitHub credential', async () => {
    mocks.resolveGithubToken.mockResolvedValue(null);
    await post({ path: PROJECT_PATH, repoUrl: REPO });
    expect(mocks.checkout).toHaveBeenCalledWith(expect.objectContaining({ token: null }));
  });

  test('checks out the requested branch and leaves the thread as is when it was found', async () => {
    mocks.checkout.mockResolvedValue(
      ok({ path: PROJECT_PATH, cloned: true, branch: 'feature/login' }),
    );
    const res = await post({ path: PROJECT_PATH, repoUrl: REPO, branch: 'feature/login' });
    expect(res.status).toBe(200);
    expect(mocks.checkout).toHaveBeenCalledWith(
      expect.objectContaining({ branch: 'feature/login' }),
    );
    expect(mocks.updateThread).not.toHaveBeenCalled();
  });

  test('records the branch actually checked out when the remote lacks the requested one', async () => {
    const res = await post({ path: PROJECT_PATH, repoUrl: REPO, branch: 'local-only' });
    expect(res.status).toBe(200);
    expect(mocks.updateThread).toHaveBeenCalledWith('t-1', { baseBranch: 'main' });
  });
});

describe('recovering and copying the work of a sandbox', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireThread.mockResolvedValue(ok({ id: 't-1', projectId: 'p-1' }));
    mocks.requireProject.mockResolvedValue(ok({ id: 'p-1', path: PROJECT_PATH }));
    mocks.resolveGithubToken.mockResolvedValue({ token: 'gh-token' });
  });

  test("asks for this thread's own copy, tells the owner and keeps the thread's base branch", async () => {
    const restored = { found: true, savedAt: '2026-12-22T10:00:00.000Z' };
    mocks.checkout.mockResolvedValue(
      ok({ path: PROJECT_PATH, cloned: true, branch: 'feature/login', restored }),
    );
    const res = await post({
      path: PROJECT_PATH,
      repoUrl: REPO,
      branch: 'main',
      restoreBackup: true,
    });
    expect(res.status).toBe(200);
    expect(mocks.checkout).toHaveBeenCalledWith(
      expect.objectContaining({ restoreThreadId: 't-1' }),
    );
    expect(mocks.announceRestoredWork).toHaveBeenCalledWith('user-1', 't-1', restored);
    expect(mocks.updateThread).not.toHaveBeenCalled();
  });

  const postBackup = () => makeApp().request('/api/threads/t-1/sandbox/backup', { method: 'POST' });

  test("copies the thread's own checkout, for its owner only", async () => {
    mocks.backup.mockResolvedValue(ok(undefined));
    expect((await postBackup()).status).toBe(200);
    expect(mocks.backup).toHaveBeenCalledWith({
      threadId: 't-1',
      userId: 'user-1',
      cwd: PROJECT_PATH,
    });

    mocks.backup.mockClear();
    mocks.requireThread.mockResolvedValue(err(notFound('Thread not found')));
    expect((await postBackup()).status).toBe(404);
    expect(mocks.backup).not.toHaveBeenCalled();
  });
});
