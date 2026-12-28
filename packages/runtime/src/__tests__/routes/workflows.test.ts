import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { Hono } from 'hono';
import { okAsync } from 'neverthrow';

import type { HonoEnv } from '../../types/hono-env.js';

const mocks = (() => ({
  getProject: vi.fn(),
  isProjectInOrg: vi.fn(),
  resolveProjectPath: vi.fn(),
  getThread: vi.fn(),
}))();

mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({
    projects: {
      getProject: mocks.getProject,
      isProjectInOrg: mocks.isProjectInOrg,
      resolveProjectPath: mocks.resolveProjectPath,
    },
  }),
}));

mock.module('../../services/thread-manager.js', () => ({
  getThread: mocks.getThread,
}));

import { workflowRuntimeRoutes } from '../../routes/workflows.js';

let workDir: string;

/** A flow whose `notify` depends on an `on_error: continue` node with the default join. */
const CONTINUE_FLOW = (name: string) => `
name: ${name}
nodes:
  - id: tests
    run_command: { command: bun test }
    on_error: continue
  - id: notify
    depends_on: [tests]
    notify: { message: done }
`;

function makeApp(userId: string | null = 'user-1') {
  const app = new Hono<HonoEnv>();
  app.use('*', async (c, next) => {
    if (userId) c.set('userId', userId);
    c.set('organizationId', null);
    await next();
  });
  app.route('/workflows', workflowRuntimeRoutes);
  return app;
}

beforeEach(async () => {
  workDir = await mkdtemp(path.join(tmpdir(), 'funny-workflow-routes-'));
  mocks.getProject.mockReset();
  mocks.isProjectInOrg.mockReset();
  mocks.resolveProjectPath.mockReset();
  mocks.getThread.mockReset();

  mocks.getProject.mockResolvedValue({ id: 'project-1', userId: 'user-1', path: workDir });
  mocks.isProjectInOrg.mockResolvedValue(false);
  mocks.resolveProjectPath.mockReturnValue(okAsync(workDir));
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

describe('workflowRuntimeRoutes', () => {
  test('requires auth', async () => {
    const res = await makeApp(null).request('/workflows?projectId=project-1');
    expect(res.status).toBe(401);
  });

  test('lists built-in workflows for an authorized project', async () => {
    const res = await makeApp().request('/workflows?projectId=project-1');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.workflows.map((workflow: { name: string }) => workflow.name)).toContain('commit');
    expect(body.workflows.find((workflow: { name: string }) => workflow.name === 'commit')).toEqual(
      expect.objectContaining({ source: 'built-in', hasOverride: false }),
    );
  });

  test('reads a workflow with parsed and graph data', async () => {
    const res = await makeApp().request('/workflows/commit?projectId=project-1');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.summary.name).toBe('commit');
    expect(body.parsed.name).toBe('commit');
    expect(body.graph.nodes.length).toBeGreaterThan(0);
  });

  test('validates YAML and returns diagnostics for invalid source', async () => {
    const res = await makeApp().request('/workflows/validate', {
      method: 'POST',
      body: JSON.stringify({ yaml: 'name: BadName\nnodes: []' }),
      headers: { 'Content-Type': 'application/json' },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.diagnostics.length).toBeGreaterThan(0);
  });

  test('a valid flow returns its warnings without failing validation', async () => {
    const res = await makeApp().request('/workflows/validate', {
      method: 'POST',
      body: JSON.stringify({ yaml: CONTINUE_FLOW('review') }),
      headers: { 'Content-Type': 'application/json' },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.diagnostics).toEqual([
      expect.objectContaining({ path: 'nodes.1.trigger_rule', severity: 'warning' }),
    ]);
  });

  test('saving a flow with only warnings succeeds and returns them', async () => {
    const res = await makeApp().request('/workflows/review', {
      method: 'PUT',
      body: JSON.stringify({ projectId: 'project-1', yaml: CONTINUE_FLOW('review') }),
      headers: { 'Content-Type': 'application/json' },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.workflow.diagnostics).toEqual([
      expect.objectContaining({ path: 'nodes.1.trigger_rule', severity: 'warning' }),
    ]);

    const read = await makeApp().request('/workflows/review?projectId=project-1');
    expect((await read.json()).diagnostics).toHaveLength(1);
  });

  test('saves project overrides to .funny/workflows', async () => {
    const yaml = `
name: commit
description: Saved override
nodes:
  - id: noop
    notify: { message: "saved" }
`;

    const res = await makeApp().request('/workflows/commit', {
      method: 'PUT',
      body: JSON.stringify({ projectId: 'project-1', yaml }),
      headers: { 'Content-Type': 'application/json' },
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.workflow.summary.source).toBe('user');
    expect(body.workflow.parsed.description).toBe('Saved override');

    const saved = await Bun.file(path.join(workDir, '.funny', 'workflows', 'commit.yaml')).text();
    expect(saved).toContain('Saved override');
  });

  test("a thread's own checkout is read for its owner only", async () => {
    const worktree = path.join(workDir, 'worktree');
    await mkdir(path.join(worktree, '.funny', 'workflows'), { recursive: true });
    await writeFile(
      path.join(worktree, '.funny', 'workflows', 'ship.yaml'),
      'name: ship\nnodes:\n  - id: go\n    run_command: { command: make ship }\n',
      'utf8',
    );
    const thread = { id: 'thread-1', userId: 'user-1', projectId: 'project-1' };
    const read = () => makeApp().request('/workflows/ship?projectId=project-1&threadId=thread-1');

    mocks.getThread.mockResolvedValue({ ...thread, worktreePath: worktree });
    const shown = await (await read()).json();
    expect(shown.yaml).toContain('make ship');
    expect(shown.summary.digest).toEqual(expect.any(String));

    mocks.getThread.mockResolvedValue({ ...thread, userId: 'x', worktreePath: worktree });
    expect((await read()).status).toBe(404);
  });

  test('runs nothing: the server does', async () => {
    const res = await makeApp().request('/workflows/commit/run', { method: 'POST', body: '{}' });
    expect(res.status).toBe(404);
  });
});
