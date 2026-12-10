import { describe, expect, mock, test } from 'bun:test';

import {
  type CleanupThreadRow,
  DEFAULT_WORKTREE_CLEANUP_POLICY,
  type ProjectWorktreeCleanup,
  type WorktreeCleanupPolicy,
} from '@funny/shared/worktree-cleanup';

import { type CleanupRunDeps, createCleanupRun } from '../../services/storage-cleanup/run.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-09T12:00:00Z');
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

function row(overrides: Partial<CleanupThreadRow> = {}): CleanupThreadRow {
  return {
    id: 't1',
    projectId: 'p1',
    isScratch: false,
    mode: 'worktree',
    runtime: 'local',
    provider: 'claude',
    status: 'completed',
    archived: false,
    worktreePath: '/wt/t1',
    branch: 'feature',
    updatedAt: ago(60),
    completedAt: ago(60),
    ...overrides,
  };
}

function setup(options: {
  policy?: Partial<WorktreeCleanupPolicy>;
  threads?: CleanupThreadRow[];
  overrides?: Record<string, ProjectWorktreeCleanup>;
  answer?: (path: string, body: unknown) => unknown;
  fail?: boolean;
}) {
  const post = mock<CleanupRunDeps['post']>(async (_userId, path, _query, body) => {
    if (options.fail) return { ok: false, error: 'runner unavailable (runner-offline)' };
    const answer = options.answer?.(path, body) ?? { removed: [], kept: [], orphaned: [] };
    return { ok: true, body: JSON.stringify(answer) };
  });
  const forgetWorktree = mock(async () => {});
  const saveReport = mock(async () => {});
  const run = createCleanupRun({
    getPolicy: async () => ({
      ...DEFAULT_WORKTREE_CLEANUP_POLICY,
      enabled: true,
      ...options.policy,
    }),
    loadThreads: async () => options.threads ?? [row()],
    getProjectOverrides: async () => new Map(Object.entries(options.overrides ?? {})),
    post,
    forgetWorktree,
    saveReport,
    now: () => NOW,
  });
  return { run, post, forgetWorktree, saveReport };
}

describe('storage cleanup run', () => {
  test("sends each project's candidates to the user's runner and records removals", async () => {
    const { run, post, forgetWorktree, saveReport } = setup({
      answer: () => ({
        removed: [{ path: '/wt/t1', threadId: 't1', triggers: ['inactive'], branchDeleted: false }],
        kept: [],
        orphaned: [],
      }),
    });
    const report = await run('u1', 'hourly');

    const [userId, path, query, body] = post.mock.calls[0];
    expect(userId).toBe('u1');
    expect(path).toBe('/api/worktrees/auto-cleanup');
    expect(query).toEqual({ projectId: 'p1' });
    expect(body).toMatchObject({
      projectId: 'p1',
      listOrphans: false,
      candidates: [{ threadId: 't1', worktreePath: '/wt/t1', keepLocalChanges: 'uncommitted' }],
    });
    expect(forgetWorktree).toHaveBeenCalledWith('t1', false);
    expect(report.removed).toEqual([
      { kind: 'worktree', projectId: 'p1', path: '/wt/t1', threadId: 't1', triggers: ['inactive'] },
    ]);
    expect(saveReport).toHaveBeenCalledTimes(1);
  });

  test('automatic cleanup off: nothing is sent, but Delete now runs and lists orphans', async () => {
    const off = setup({ policy: { enabled: false } });
    await off.run('u1', 'hourly');
    expect(off.post).not.toHaveBeenCalled();

    const manual = setup({
      policy: { enabled: false },
      answer: () => ({ removed: [], kept: [], orphaned: ['/wt/stray'] }),
    });
    const report = await manual.run('u1', 'manual');
    expect(manual.post.mock.calls[0][3]).toMatchObject({ listOrphans: true });
    expect(report.orphaned).toEqual([{ projectId: 'p1', path: '/wt/stray' }]);
  });

  test("a project set to Off is skipped; a custom one runs with the user's switch off", async () => {
    const off = setup({ overrides: { p1: { mode: 'off' } } });
    await off.run('u1', 'manual');
    expect(off.post).not.toHaveBeenCalled();

    const custom = setup({
      policy: { enabled: false },
      overrides: {
        p1: {
          mode: 'custom',
          rules: {
            inactiveDays: 30,
            settledDays: null,
            mergedPrs: false,
            settledWithoutCommits: false,
            keepLocalChanges: 'any-local-files',
          },
        },
      },
    });
    await custom.run('u1', 'hourly');
    expect(custom.post.mock.calls[0][3]).toMatchObject({
      candidates: [{ keepLocalChanges: 'any-local-files', triggers: ['inactive'] }],
    });
  });

  test('an unreachable runner is reported, nothing is forgotten', async () => {
    const { run, forgetWorktree } = setup({ fail: true });
    const report = await run('u1', 'hourly');
    expect(report.errors).toEqual([
      { projectId: 'p1', message: 'runner unavailable (runner-offline)' },
    ]);
    expect(forgetWorktree).not.toHaveBeenCalled();
  });

  test('skipped worktrees appear as kept with their reason', async () => {
    const { run, post } = setup({ threads: [row({ status: 'running' })] });
    const report = await run('u1', 'hourly');
    expect(post).not.toHaveBeenCalled();
    expect(report.kept[0]).toMatchObject({ reason: 'active-session', path: '/wt/t1' });
  });

  test('scratch candidates go to the scratch route', async () => {
    const { run, post } = setup({
      threads: [
        row({
          id: 's1',
          isScratch: true,
          projectId: null,
          mode: 'local',
          worktreePath: null,
          branch: null,
        }),
      ],
      answer: (path) =>
        path === '/api/threads/scratch-cleanup'
          ? {
              removed: [
                {
                  path: '/scratch/u1/s1',
                  threadId: 's1',
                  triggers: ['inactive'],
                  branchDeleted: false,
                },
              ],
              kept: [],
              orphaned: [],
            }
          : undefined,
    });
    const report = await run('u1', 'hourly');
    expect(post.mock.calls[0][1]).toBe('/api/threads/scratch-cleanup');
    expect(report.removed[0]).toMatchObject({ kind: 'scratch', path: '/scratch/u1/s1' });
  });
});
