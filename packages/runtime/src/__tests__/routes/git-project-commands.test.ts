/**
 * The commands of a project's folder, against a real temporary repository. The
 * folder has no thread: a lookup of one by the project's id is refused by the
 * server, which failed the command (a hard reset after it had run, so its undo
 * was never recorded).
 */
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Hono } from 'hono';
import { ok } from 'neverthrow';

let cwd = '';
let bare = '';
const recorded: Array<{ spec: any; outcome: any }> = [];
const tokenOf = vi.fn(async (_userId: string, _projectId?: string) => null);

const actualGitHelpers = await import('../../routes/git/helpers.js');
const actualThreadManager = await import('../../services/thread-manager.js');
const actualActivityTracker = await import('../../services/activity-tracker.js');
const actualRegistry = await import('../../services/service-registry.js');

mock.module('../../routes/git/helpers.js', () => ({
  ...actualGitHelpers,
  requireProjectCwd: async () => ok(cwd),
}));
mock.module('../../services/thread-manager.js', () => ({
  ...actualThreadManager,
  getThread: async () => {
    throw new Error('operation is not authorized');
  },
}));
mock.module('../../services/activity-tracker.js', () => ({
  ...actualActivityTracker,
  recordActivity: vi.fn(async (spec: any, outcome: any) => void recorded.push({ spec, outcome })),
}));
mock.module('../../services/service-registry.js', () => ({
  ...actualRegistry,
  getServices: () => ({
    profile: { getGitIdentity: async () => null, getGithubToken: tokenOf },
  }),
}));
// The real one starts its daemon when it is loaded.
mock.module('../../services/pty-manager.js', () => ({ killPtysUnderPath: () => 0 }));

const { stageRoutes } = await import('../../routes/git/stage.js');
const { remoteRoutes } = await import('../../routes/git/remote.js');
const { workflowRoutes } = await import('../../routes/git/workflow.js');

const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function post(route: string, body: Record<string, string>) {
  const app = new Hono<any>();
  app.use('*', async (c, next) => {
    c.set('userId', 'u1');
    await next();
  });
  for (const routes of [stageRoutes, remoteRoutes, workflowRoutes]) app.route('/git', routes);
  return app.request(`/git/project/p1/${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function commit(file: string): Promise<string> {
  await writeFile(join(cwd, file), `${file}\n`);
  git('add', file);
  git('commit', '-qm', file);
  return git('rev-parse', 'HEAD');
}

let first = '';
let second = '';
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), 'funny-project-commands-'));
  bare = await mkdtemp(join(tmpdir(), 'funny-project-commands-origin-'));
  recorded.length = 0;
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'T');
  git('config', 'user.email', 't@example.com');
  first = await commit('a.txt');
  second = await commit('b.txt');
});
afterEach(async () => {
  await rm(cwd, { recursive: true, force: true });
  await rm(bare, { recursive: true, force: true });
});

describe("a command of a project's folder", () => {
  test('reverts a commit', async () => {
    expect((await post('revert-commit', { hash: second })).status).toBe(200);
    expect(git('rev-parse', 'HEAD^')).toBe(second);
    expect(git('diff', first, '--stat')).toBe('');
    expect(tokenOf).toHaveBeenLastCalledWith('u1', 'p1');
  });

  test('resets to a commit, and records how to undo it', async () => {
    expect((await post('reset-hard', { hash: first })).status).toBe(200);
    expect(git('rev-parse', 'HEAD')).toBe(first);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]!.spec).toMatchObject({ projectId: 'p1', input: { action: 'reset-hard' } });
    expect(recorded[0]!.outcome.resultRef.snapshot).toMatch(/^refs\/funny\/undo\//);
  });

  test('checks out a commit', async () => {
    expect((await post('checkout-commit', { hash: first })).status).toBe(200);
    expect(git('rev-parse', 'HEAD')).toBe(first);
  });

  test('cherry-picks a commit', async () => {
    git('checkout', '-qb', 'other', first);
    const picked = await commit('c.txt');
    git('checkout', '-q', 'main');
    expect((await post('cherry-pick', { hash: picked })).status).toBe(200);
    expect(git('rev-parse', 'HEAD^')).toBe(second);
  });

  test('merges its branch into another', async () => {
    git('branch', 'base', first);
    expect((await post('merge-current-into', { targetBranch: 'base' })).status).toBe(200);
    expect(git('merge-base', '--is-ancestor', second, 'base')).toBe('');
  });

  test('pushes a branch', async () => {
    execFileSync('git', ['init', '-q', '--bare', bare]);
    git('remote', 'add', 'origin', bare);
    expect((await post('push-branch', { branch: 'main' })).status).toBe(200);
    expect(git('ls-remote', 'origin', 'main')).toStartWith(second);
  });
});
