/**
 * The workspace module (track-funny-actions, design D3): target validation,
 * processes stopped before removal, effects per step, one activity per cleanup.
 */
import { describe, expect, test } from 'bun:test';

import type { BranchRemovalFacts } from '@funny/core/git';
import { badRequest, internal } from '@funny/shared/errors';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { createActivityTracker } from '../../services/activity-tracker.js';
import {
  createWorkspaceCleanup,
  type WorkspaceCleanupDeps,
} from '../../services/workspace-cleanup.js';

const PROJECT = '/repo';
const WORKTREE = '/home/me/.funny/worktrees/repo/feature';

function setup(overrides: Partial<WorkspaceCleanupDeps> = {}) {
  const calls: string[] = [];
  const reports: { eventType: string; payload: any }[] = [];
  const tracker = createActivityTracker({
    reporter: {
      request: async (eventType, payload) => {
        reports.push({ eventType, payload });
        return { ok: true };
      },
    },
    emitToUser: () => {},
    retryTimes: 0,
    newId: () => 'act-1',
  });
  const cleanup = createWorkspaceCleanup({
    checkWorktreePathInProject: () => null,
    isRegisteredWorktreePath: () => okAsync(true),
    stopCommandsByCwd: async () => {
      calls.push('stop-commands');
      return ['dev server'];
    },
    stopLeftoverProcesses: async () => {
      calls.push('stop-leftovers');
      return ['vite'];
    },
    pruneWorktreeRecords: () => okAsync(undefined),
    killPtysUnderPath: () => {
      calls.push('kill-ptys');
      return ['zsh'];
    },
    invalidateSearchIndex: async () => {
      calls.push('invalidate');
    },
    forgetSymbolIndex: () => {},
    forgetGitCaches: () => {},
    removeWorktree: () => {
      calls.push('remove-worktree');
      return okAsync(undefined);
    },
    removeBranch: () => {
      calls.push('remove-branch');
      return okAsync(undefined);
    },
    pruneOrphanWorktrees: () => okAsync([]),
    removeDirectory: async () => {
      calls.push('rm');
    },
    pathExists: () => true,
    removeThreadCheckpoints: async (_projectPath: string, threadId: string) => {
      calls.push(`checkpoints:${threadId}`);
      return 0;
    },
    forgetThreadHead: async (_projectPath: string, threadId: string) => {
      calls.push(`head:${threadId}`);
    },
    trackActivity: tracker.trackActivity,
    recordActivity: tracker.recordActivity,
    ...overrides,
  });
  const terminal = () => reports.find((r) => r.payload?.patch?.status)?.payload.patch;
  return { cleanup, calls, reports, tracker, terminal };
}

const REQUEST = {
  userId: 'u1',
  projectId: 'p1',
  projectPath: PROJECT,
  threadId: 't1',
  worktreePath: WORKTREE,
  branch: 'feature',
  deleteBranch: true,
  reason: 'thread-archived' as const,
};

describe('cleanupWorkspace', () => {
  test('stops processes, removes the worktree, deletes the branch and records it', async () => {
    const { cleanup, calls, reports, tracker, terminal } = setup();
    const result = await cleanup.cleanupWorkspace(REQUEST);
    await tracker.flush();

    expect(result.isOk()).toBe(true);
    expect(calls).toEqual([
      'stop-commands',
      'kill-ptys',
      'stop-leftovers',
      'invalidate',
      'remove-worktree',
      'remove-branch',
      'checkpoints:t1',
      'head:t1',
    ]);
    expect(reports[0].payload).toMatchObject({
      kind: 'workspace.cleanup',
      origin: 'implicit',
      threadId: 't1',
      input: { reason: 'thread-archived', branch: 'feature', deleteBranch: true },
    });
    expect(terminal()).toEqual({
      status: 'succeeded',
      effects: [
        { effect: 'command-stopped', target: 'dev server' },
        { effect: 'terminal-closed', target: 'zsh' },
        { effect: 'command-stopped', target: 'vite' },
        { effect: 'worktree-removed', target: WORKTREE },
        { effect: 'branch-deleted', target: 'feature' },
      ],
    });
  });

  test('drops the git read caches of the removed worktree', async () => {
    const forgotten: string[] = [];
    const { cleanup, tracker } = setup({ forgetGitCaches: (dir) => forgotten.push(dir) });
    await cleanup.cleanupWorkspace(REQUEST);
    await tracker.flush();
    expect(forgotten).toEqual([WORKTREE]);
  });

  test('a cleanup that leaves the thread keeps its recorded head', async () => {
    const { cleanup, calls, tracker } = setup();
    await cleanup.cleanupWorkspace({ ...REQUEST, reason: 'merged' });
    await tracker.flush();
    expect(calls).toContain('checkpoints:t1');
    expect(calls).not.toContain('head:t1');
  });

  test('a manual cleanup is user-started', async () => {
    const { cleanup, reports, tracker } = setup();
    await cleanup.cleanupWorkspace({ ...REQUEST, reason: 'manual' });
    await tracker.flush();
    expect(reports[0].payload.origin).toBe('user');
  });

  test('refuses a path git does not list for the project, removing nothing', async () => {
    const { cleanup, calls, tracker, terminal } = setup({
      isRegisteredWorktreePath: () => okAsync(false),
    });
    const result = await cleanup.cleanupWorkspace(REQUEST);
    await tracker.flush();
    expect(result.isErr()).toBe(true);
    expect(calls).toEqual([]);
    expect(terminal().status).toBe('failed');
  });

  test('a worktree git no longer lists and whose folder is gone still has its branch deleted', async () => {
    const { cleanup, calls, tracker, terminal } = setup({
      isRegisteredWorktreePath: () => okAsync(false),
      pathExists: () => false,
    });
    const result = await cleanup.cleanupWorkspace(REQUEST);
    await tracker.flush();
    expect(result.isOk()).toBe(true);
    expect(calls).toEqual(['remove-branch', 'checkpoints:t1', 'head:t1']);
    expect(terminal()).toEqual({
      status: 'succeeded',
      effects: [{ effect: 'branch-deleted', target: 'feature' }],
    });
  });

  test('a worktree that cannot be removed still has its branch step, and the cleanup fails', async () => {
    const { cleanup, calls, tracker, terminal } = setup({
      removeWorktree: () => errAsync(internal('file locked')),
    });
    const result = await cleanup.cleanupWorkspace(REQUEST);
    await tracker.flush();
    expect(result._unsafeUnwrapErr().message).toBe('file locked');
    expect(calls).toContain('remove-branch');
    expect(terminal().status).toBe('failed');
    expect(terminal().effects).toContainEqual({ effect: 'branch-deleted', target: 'feature' });
  });

  test('refuses the main checkout', async () => {
    const { cleanup, calls } = setup();
    const result = await cleanup.cleanupWorkspace({ ...REQUEST, worktreePath: `${PROJECT}/` });
    expect(result._unsafeUnwrapErr().message).toContain('project checkout');
    expect(calls).toEqual([]);
  });

  test('refuses a path outside the worktree base', async () => {
    const { cleanup, calls } = setup({
      checkWorktreePathInProject: () => badRequest('outside the worktree base'),
    });
    expect((await cleanup.cleanupWorkspace(REQUEST)).isErr()).toBe(true);
    expect(calls).toEqual([]);
  });

  test('a failed branch deletion fails the activity and keeps the worktree effect', async () => {
    const { cleanup, tracker, terminal } = setup({
      removeBranch: () => errAsync(internal('branch is checked out')),
    });
    const result = await cleanup.cleanupWorkspace(REQUEST);
    await tracker.flush();
    expect(result.isErr()).toBe(true);
    const patch = terminal();
    expect(patch.status).toBe('failed');
    expect(patch.error).toContain('branch is checked out');
    expect(patch.effects).toContainEqual({ effect: 'worktree-removed', target: WORKTREE });
    expect(patch.effects).not.toContainEqual({ effect: 'branch-deleted', target: 'feature' });
  });

  test('keeps the branch when deleteBranch is false', async () => {
    const { cleanup, calls } = setup();
    await cleanup.cleanupWorkspace({ ...REQUEST, deleteBranch: false });
    expect(calls).not.toContain('remove-branch');
  });
});

describe('pruneOrphans', () => {
  test('records the removed folders', async () => {
    const { cleanup, reports, tracker } = setup({
      pruneOrphanWorktrees: () => okAsync(['/w/a', '/w/b']),
    });
    const result = await cleanup.pruneOrphans({
      userId: 'u1',
      projectId: 'p1',
      projectPath: PROJECT,
    });
    expect(await result.finished).toBe(2);
    await tracker.flush();
    expect(reports).toHaveLength(1);
    expect(reports[0].payload).toMatchObject({
      kind: 'workspace.prune',
      status: 'succeeded',
      origin: 'implicit',
      effects: [
        { effect: 'directory-removed', target: '/w/a' },
        { effect: 'directory-removed', target: '/w/b' },
      ],
    });
  });

  test('records nothing when nothing was removed', async () => {
    const { cleanup, reports } = setup();
    const run = await cleanup.pruneOrphans({
      userId: 'u1',
      projectId: 'p1',
      projectPath: PROJECT,
    });
    await run.finished;
    expect(reports).toHaveLength(0);
  });

  const PRUNE = { userId: 'u1', projectId: 'p1', projectPath: PROJECT };

  test('does not wait for the folders, and runs once per project', async () => {
    let runs = 0;
    let finish: (dirs: string[]) => void = () => {};
    const { cleanup } = setup({
      pruneOrphanWorktrees: () => {
        runs++;
        return ResultAsync.fromSafePromise(new Promise<string[]>((r) => (finish = r)));
      },
    });
    // Both resolve while the first removal is still at work.
    const first = await cleanup.pruneOrphans(PRUNE);
    const second = await cleanup.pruneOrphans(PRUNE);
    expect(runs).toBe(1);
    finish(['/w/a']);
    expect(await Promise.all([first.finished, second.finished])).toEqual([1, 1]);
    const third = await cleanup.pruneOrphans(PRUNE);
    expect(runs).toBe(2);
    finish([]);
    await third.finished;
  });

  test('stops what runs in a folder first, and leaves a failed one alone for a while', async () => {
    let now = 1_000;
    const tried: string[] = [];
    const { cleanup, calls } = setup({
      now: () => now,
      pruneOrphanWorktrees: (_project, options) =>
        ResultAsync.fromSafePromise(
          (async () => {
            if (options?.skip?.('/w/busy')) return [];
            await options?.beforeRemove?.('/w/busy');
            tried.push('/w/busy');
            options?.onFailure?.('/w/busy', internal('in use'));
            return [];
          })(),
        ),
    });
    const prune = async () => (await cleanup.pruneOrphans(PRUNE)).finished;
    await prune();
    expect(calls).toContain('stop-leftovers');
    await prune();
    expect(tried).toHaveLength(1);
    now += 11 * 60_000;
    await prune();
    expect(tried).toHaveLength(2);
  });
});

describe('removeScratchWorkspace', () => {
  test('closes terminals, removes the directory and records it', async () => {
    const { cleanup, calls, tracker, terminal } = setup();
    const result = await cleanup.removeScratchWorkspace({
      userId: 'u1',
      threadId: 't1',
      scratchPath: '/home/me/.funny/scratch/u1/t1',
    });
    await tracker.flush();
    expect(result.isOk()).toBe(true);
    expect(calls.indexOf('kill-ptys')).toBeLessThan(calls.indexOf('rm'));
    expect(terminal().effects).toContainEqual({
      effect: 'directory-removed',
      target: '/home/me/.funny/scratch/u1/t1',
    });
  });
});

describe('deleteBranch', () => {
  const FACTS: BranchRemovalFacts = {
    branch: 'feature',
    exists: true,
    defaultBranch: 'master',
    unmergedCommits: 0,
    checkedOutAt: null,
    hasRemote: true,
  };
  const BRANCH_REQUEST = {
    userId: 'u1',
    projectId: 'p1',
    projectPath: PROJECT,
    branch: 'feature',
    where: 'local' as const,
  };

  function withFacts(facts: Partial<BranchRemovalFacts> = {}) {
    const remote: string[] = [];
    const ctx = setup({
      branchRemovalFacts: () => okAsync({ ...FACTS, ...facts }),
      deleteRemoteBranch: (_cwd, branch) => {
        remote.push(branch);
        return okAsync(undefined);
      },
    });
    return { ...ctx, remote };
  }

  test('deletes a merged local branch and records it', async () => {
    const { cleanup, calls, reports, tracker, terminal } = withFacts();
    const result = await cleanup.deleteBranch(BRANCH_REQUEST);
    await tracker.flush();
    expect(result.isOk()).toBe(true);
    expect(calls).toEqual(['remove-branch']);
    expect(reports[0].payload).toMatchObject({
      kind: 'branch.delete',
      origin: 'user',
      input: { branch: 'feature', where: 'local' },
    });
    expect(terminal()).toEqual({
      status: 'succeeded',
      effects: [{ effect: 'branch-deleted', target: 'feature' }],
    });
  });

  test('refuses an unmerged branch unless the user confirmed the commits it loses', async () => {
    const { cleanup, calls, reports, tracker } = withFacts({ unmergedCommits: 3 });
    const unconfirmed = await cleanup.deleteBranch(BRANCH_REQUEST);
    const stale = await cleanup.deleteBranch({ ...BRANCH_REQUEST, confirmedUnmergedCommits: 2 });
    await tracker.flush();
    expect(unconfirmed._unsafeUnwrapErr().type).toBe('CONFLICT');
    expect(stale._unsafeUnwrapErr().type).toBe('CONFLICT');
    expect(calls).toEqual([]);
    expect(reports).toEqual([]);

    const confirmed = await cleanup.deleteBranch({
      ...BRANCH_REQUEST,
      confirmedUnmergedCommits: 3,
    });
    await tracker.flush();
    expect(confirmed.isOk()).toBe(true);
    expect(calls).toEqual(['remove-branch']);
    expect(reports[0].payload.input).toMatchObject({ unmergedCommits: 3 });
  });

  test('never deletes the default branch, locally or on origin', async () => {
    const { cleanup, calls, remote } = withFacts({ defaultBranch: 'feature' });
    const local = await cleanup.deleteBranch(BRANCH_REQUEST);
    const origin = await cleanup.deleteBranch({ ...BRANCH_REQUEST, where: 'origin' });
    expect(local._unsafeUnwrapErr().type).toBe('BAD_REQUEST');
    expect(origin._unsafeUnwrapErr().type).toBe('BAD_REQUEST');
    expect(calls).toEqual([]);
    expect(remote).toEqual([]);
  });

  test('refuses a branch checked out in a worktree', async () => {
    const { cleanup, calls } = withFacts({ checkedOutAt: WORKTREE });
    const result = await cleanup.deleteBranch(BRANCH_REQUEST);
    expect(result._unsafeUnwrapErr().type).toBe('CONFLICT');
    expect(calls).toEqual([]);
  });

  test('a local branch already gone is a success that records nothing', async () => {
    const { cleanup, calls, reports, tracker } = withFacts({ exists: false });
    const result = await cleanup.deleteBranch(BRANCH_REQUEST);
    await tracker.flush();
    expect(result._unsafeUnwrap().effects).toEqual([]);
    expect(calls).toEqual([]);
    expect(reports).toEqual([]);
  });

  test('deletes the branch on origin, even when it is checked out locally', async () => {
    const { cleanup, calls, remote, tracker, terminal } = withFacts({ checkedOutAt: WORKTREE });
    const result = await cleanup.deleteBranch({ ...BRANCH_REQUEST, where: 'origin' });
    await tracker.flush();
    expect(result.isOk()).toBe(true);
    expect(remote).toEqual(['feature']);
    expect(calls).toEqual([]);
    expect(terminal()).toEqual({
      status: 'succeeded',
      effects: [{ effect: 'remote-branch-deleted', target: 'origin/feature' }],
    });
  });

  test('a failed push to origin ends the activity failed', async () => {
    const { cleanup, tracker, terminal } = setup({
      branchRemovalFacts: () => okAsync(FACTS),
      deleteRemoteBranch: () => errAsync(internal('permission denied')),
    });
    const result = await cleanup.deleteBranch({ ...BRANCH_REQUEST, where: 'origin' });
    await tracker.flush();
    expect(result.isErr()).toBe(true);
    expect(terminal().status).toBe('failed');
  });
});
