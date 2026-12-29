/** The runner's side of a workflow run: the bundle of the thread's checkout, and its steps. */
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { notFound } from '@funny/shared/errors';
import type { JsonValue } from '@funny/shared/json';
import { openWorkflowBundle } from '@funny/workflows';
import { Hono } from 'hono';
import { err, ok } from 'neverthrow';

import type { HonoEnv } from '../../types/hono-env.js';

const mocks = (() => ({
  requireThread: vi.fn(),
  requireProject: vi.fn(),
  startInFirstWorktree: vi.fn(),
  startWorkflowStep: vi.fn(),
  getWorkflowStep: vi.fn(),
  stopWorkflowStep: vi.fn(),
}))();

const actualHelpers = await import('../../utils/route-helpers.js');
mock.module('../../utils/route-helpers.js', () => ({
  ...actualHelpers,
  requireThread: mocks.requireThread,
  requireProject: mocks.requireProject,
}));
const actualFirst = await import('../../services/thread-service/first-worktree.js');
mock.module('../../services/thread-service/first-worktree.js', () => ({
  ...actualFirst,
  startInFirstWorktree: mocks.startInFirstWorktree,
}));
const actualSteps = await import('../../services/workflow-steps.js');
mock.module('../../services/workflow-steps.js', () => ({
  ...actualSteps,
  startWorkflowStep: mocks.startWorkflowStep,
  getWorkflowStep: mocks.getWorkflowStep,
  stopWorkflowStep: mocks.stopWorkflowStep,
}));

const { workflowRunRoutes } = await import('../../routes/workflow-runs.js');

let project: string;
let worktree: string;

interface ThreadPatch {
  status?: string;
  branch?: string;
  worktreePath?: string | null;
  runtime?: string;
  isScratch?: boolean;
}

const thread = (patch: ThreadPatch = {}) =>
  mocks.requireThread.mockResolvedValue(
    ok({
      id: 't1',
      projectId: 'p1',
      userId: 'alice',
      mode: 'worktree',
      status: 'completed',
      worktreePath: worktree,
      ...patch,
    }),
  );

async function writeWorkflow(checkout: string, name: string, body: string) {
  await mkdir(join(checkout, '.funny/workflows'), { recursive: true });
  await writeFile(join(checkout, '.funny/workflows', `${name}.yaml`), `name: ${name}\n${body}`);
}

const NOTIFY = (message: string) => `nodes:\n  - { id: a, notify: { message: ${message} } }\n`;

function request(method: string, path: string, body?: JsonValue) {
  const app = new Hono<HonoEnv>();
  app.use('*', async (c, next) => {
    c.set('userId', 'alice');
    c.set('organizationId', null);
    await next();
  });
  app.route('/api/threads', workflowRunRoutes);
  return app.request(`/api/threads/t1/${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const bundleOf = (name: string) => request('POST', 'workflow-bundle', { name });

beforeEach(async () => {
  vi.clearAllMocks();
  project = await mkdtemp(join(tmpdir(), 'funny-wf-project-'));
  worktree = await mkdtemp(join(tmpdir(), 'funny-wf-worktree-'));
  await writeFile(join(worktree, '.git'), 'gitdir: elsewhere');
  mocks.requireProject.mockResolvedValue(ok({ id: 'p1', path: project }));
  thread();
});
afterEach(async () => {
  await rm(project, { recursive: true, force: true });
  await rm(worktree, { recursive: true, force: true });
});

describe('workflow bundle', () => {
  test("is the worktree's version, not the project's, with what it calls", async () => {
    await writeWorkflow(project, 'commit', NOTIFY('project'));
    await writeWorkflow(worktree, 'commit', NOTIFY('worktree'));
    const res = await bundleOf('code-quality');
    expect(res.status).toBe(200);
    const { state, bundle } = await res.json();
    expect(state).toBe('ready');
    expect(Object.keys(bundle.workflows).sort()).toEqual([
      'code-quality',
      'code-review',
      'commit',
      'pre-push',
    ]);
    expect(bundle.workflows.commit).toContain('worktree');
    expect(bundle.agents.reviewer).toMatchObject({ provider: 'claude', permissionMode: 'plan' });
    expect(bundle.agents.reviewer).not.toHaveProperty('systemPrompt');
    expect(openWorkflowBundle(bundle).ok).toBe(true);
  });

  test('a thread without its first worktree gets it, and the bundle waits', async () => {
    thread({ status: 'idle', worktreePath: null, branch: 'funny/x' });
    const res = await bundleOf('commit');
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ state: 'preparing' });
    expect(mocks.startInFirstWorktree).toHaveBeenCalledWith(
      expect.objectContaining({ branch: 'funny/x', projectPath: project }),
      expect.any(Function),
      'idle',
    );
    // Asked again while it is made: nothing is started twice.
    thread({ status: 'setting_up', worktreePath: null, branch: 'funny/x' });
    expect((await bundleOf('commit')).status).toBe(202);
    expect(mocks.startInFirstWorktree).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['its worktree is gone', { worktreePath: '/nowhere/x' }, 409, 'worktree-missing'],
    ['it lost its worktree', { worktreePath: null }, 409, 'worktree-missing'],
    ['it is a sandbox thread', { runtime: 'sandbox' }, 400, 'workflow-not-allowed'],
    ['it is a scratch thread', { isScratch: true }, 400, 'workflow-not-allowed'],
  ])('is refused when %s', async (_why, patch, status, code) => {
    thread(patch);
    const res = await bundleOf('commit');
    expect(res.status).toBe(status);
    expect(await res.json()).toMatchObject({ code });
  });

  test('an unknown workflow and one that calls an unknown one are refused', async () => {
    expect(await (await bundleOf('nope')).json()).toMatchObject({ code: 'workflow-not-found' });
    await writeWorkflow(worktree, 'top', 'nodes:\n  - { id: a, pipeline: { name: gone } }\n');
    expect(await (await bundleOf('top')).json()).toMatchObject({ code: 'workflow-not-valid' });
  });

  test("another user's thread is not found", async () => {
    mocks.requireThread.mockResolvedValue(err(notFound('Thread not found')));
    expect((await bundleOf('commit')).status).toBe(404);
  });
});

describe('workflow steps', () => {
  const body = { key: 'r/a/1/1', action: { kind: 'command', command: 'bun test' } };

  test("start in the thread's checkout", async () => {
    mocks.startWorkflowStep.mockReturnValue({ state: 'running' });
    const res = await request('POST', 'workflow-steps', body);
    expect(await res.json()).toEqual({ state: 'running' });
    expect(mocks.startWorkflowStep).toHaveBeenCalledWith(
      { id: 't1', projectId: 'p1', userId: 'alice', cwd: worktree },
      body.key,
      body.action,
    );
  });

  test('never in the project of a worktree thread, nor with an unknown action', async () => {
    expect(
      (await request('POST', 'workflow-steps', { ...body, action: { kind: 'merge' } })).status,
    ).toBe(400);
    thread({ worktreePath: null });
    expect((await request('POST', 'workflow-steps', body)).status).toBe(409);
    expect(mocks.startWorkflowStep).not.toHaveBeenCalled();
  });

  test('a key with slashes is read back whole, and an unknown one answers 404', async () => {
    const path = `workflow-steps/${encodeURIComponent(body.key)}`;
    mocks.getWorkflowStep.mockReturnValue({ state: 'done', result: { ok: true } });
    expect(await (await request('GET', path)).json()).toMatchObject({ state: 'done' });
    expect(mocks.getWorkflowStep).toHaveBeenCalledWith('t1', body.key);
    mocks.getWorkflowStep.mockReturnValue(null);
    const res = await request('GET', path);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: 'workflow-step-unknown' });
    mocks.stopWorkflowStep.mockReturnValue(true);
    expect((await request('DELETE', path)).status).toBe(200);
  });
});
