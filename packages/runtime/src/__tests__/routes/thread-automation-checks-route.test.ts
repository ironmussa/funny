/**
 * The check of an automation's run (openspec automation-workspace, D3): in the
 * workspace of a read-only thread, never in the project's own directory.
 */
import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';
import { join } from 'node:path';

import { Hono } from 'hono';
import { ok } from 'neverthrow';

const mocks = (() => ({ requireThread: vi.fn(), requireProject: vi.fn() }))();

const actualHelpers = await import('../../utils/route-helpers.js');
mock.module('../../utils/route-helpers.js', () => ({ ...actualHelpers, ...mocks }));

const { threadAutomationCheckRoutes } = await import('../../routes/thread-automation-checks.js');
import type { HonoEnv } from '../../types/hono-env.js';

/** A directory with a `.git`: this repository's own checkout. */
const CHECKOUT = join(import.meta.dir, '../../../../..');
const THREAD = {
  id: 't-1',
  userId: 'user-1',
  projectId: 'p-1',
  mode: 'worktree',
  worktreePath: CHECKOUT,
  baseBranch: 'main',
  readOnly: true,
};

const app = new Hono<HonoEnv>();
app.use('*', async (c, next) => {
  c.set('userId', 'user-1');
  c.set('organizationId', null);
  await next();
});
app.route('/api/threads', threadAutomationCheckRoutes);

const PATH = '/api/threads/t-1/automation-checks';
const start = () =>
  app.request(PATH, { method: 'POST', body: JSON.stringify({ command: 'echo found' }) });

describe('thread automation checks route', () => {
  beforeEach(() => {
    mocks.requireThread.mockResolvedValue(ok(THREAD));
    mocks.requireProject.mockResolvedValue(ok({ id: 'p-1', path: '/nowhere/project' }));
  });

  test("runs in the thread's workspace, and only that thread finds the job", async () => {
    const started = await start();
    expect(started.status).toBe(202);
    const { jobId } = await started.json();

    mocks.requireThread.mockResolvedValue(ok({ ...THREAD, id: 't-2' }));
    expect((await app.request(`/api/threads/t-2/automation-checks/${jobId}`)).status).toBe(404);

    mocks.requireThread.mockResolvedValue(ok(THREAD));
    const read = async () => (await app.request(`${PATH}/${jobId}`)).json();
    let answer = await read();
    for (let i = 0; i < 200 && answer.state === 'running'; i++) {
      await Bun.sleep(20);
      answer = await read();
    }
    expect(answer).toMatchObject({
      state: 'done',
      result: { ok: true, branch: 'main', lines: ['found'] },
    });
  });

  test("a sandbox's thread is checked in its checkout, only by the sandbox's own runner", async () => {
    const inSandbox = { ...THREAD, mode: 'local', runtime: 'sandbox', worktreePath: null };
    mocks.requireThread.mockResolvedValue(ok(inSandbox));
    mocks.requireProject.mockResolvedValue(ok({ id: 'p-1', path: CHECKOUT }));
    // The member's own machine has a project at that path too: it must not run there.
    expect((await start()).status).toBe(409);
    process.env.FUNNY_LLM_PROXY_TOKEN = 'token';
    try {
      expect((await start()).status).toBe(202);
    } finally {
      delete process.env.FUNNY_LLM_PROXY_TOKEN;
    }
  });

  test.each([
    ['one that may write', { readOnly: false }, 400],
    ['one whose worktree is gone', { worktreePath: '/nowhere/t-1' }, 409],
    ['one with no worktree recorded', { worktreePath: null }, 409],
    ['one in the project directory', { mode: 'local', worktreePath: null }, 409],
  ])('a thread is refused: %s', async (_name, change, status) => {
    mocks.requireThread.mockResolvedValue(ok({ ...THREAD, ...change }));
    expect((await start()).status).toBe(status);
  });
});
