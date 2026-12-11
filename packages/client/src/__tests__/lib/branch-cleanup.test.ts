import { describe, expect, test } from 'bun:test';

import { type BranchCleanupContext, branchCleanupTargets } from '@/lib/branch-cleanup';
import type { FoldedRef, GraphBranchSummary } from '@/lib/graph-refs';

function local(name: string, extra: Partial<FoldedRef> = {}): FoldedRef {
  return { kind: 'local', name, isCurrent: false, ...extra };
}

function summary(branch: string, extra: Partial<GraphBranchSummary> = {}): GraphBranchSummary {
  return {
    branch,
    localRef: branch,
    isCurrent: false,
    ahead: 0,
    behind: 0,
    state: 'local-only',
    primaryAction: 'publish',
    ...extra,
  } as GraphBranchSummary;
}

const CONTEXT: BranchCleanupContext = {
  projectId: 'p1',
  defaultBranch: 'master',
  mainCheckoutBranch: 'develop',
  worktreePathByBranch: new Map([
    ['wt-free', '/wt/free'],
    ['wt-thread', '/wt/thread'],
    ['wt-running', '/wt/running'],
  ]),
  threadByWorktreePath: new Map([
    ['/wt/thread', { id: 't1', title: 'Fix', active: false }],
    ['/wt/running', { id: 't2', title: 'Busy', active: true }],
  ]),
};

const NO_SUMMARIES = new Map<string, GraphBranchSummary>();

describe('branchCleanupTargets', () => {
  test('never offers the default branch, the main checkout branch or the current branch', () => {
    const targets = branchCleanupTargets(
      [local('master'), local('develop'), local('here', { isCurrent: true })],
      new Map([['master', summary('master', { remoteRef: 'origin/master' })]]),
      CONTEXT,
    );
    expect(targets.deleteLocal).toEqual([]);
    expect(targets.deleteRemote).toEqual([]);
  });

  test('never offers a remote-only ref, a tag or the stash', () => {
    const targets = branchCleanupTargets(
      [
        { kind: 'remote', name: 'origin/feat', isCurrent: false },
        { kind: 'tag', name: 'v1', isCurrent: false },
        local('refs/stash'),
      ],
      NO_SUMMARIES,
      CONTEXT,
    );
    expect(targets.deleteLocal).toEqual([]);
    expect(targets.deleteRemote).toEqual([]);
  });

  test('a worktree without a thread is removed, a thread worktree is archived', () => {
    const targets = branchCleanupTargets(
      [local('wt-free'), local('wt-thread'), local('wt-running')],
      NO_SUMMARIES,
      CONTEXT,
    );
    expect(targets.removeWorktree).toEqual([{ branch: 'wt-free', worktreePath: '/wt/free' }]);
    expect(targets.archiveThread).toEqual([
      {
        branch: 'wt-thread',
        worktreePath: '/wt/thread',
        thread: { id: 't1', title: 'Fix', active: false },
      },
    ]);
    // A branch checked out in a worktree is never deleted on its own.
    expect(targets.deleteLocal).toEqual([]);
  });

  test('a branch checked out nowhere is deleted locally, and on origin when origin has it', () => {
    const targets = branchCleanupTargets(
      [local('feat'), local('synced', { syncedRemote: 'origin/synced' }), local('pushed')],
      new Map([['pushed', summary('pushed', { remoteRef: 'origin/pushed' })]]),
      CONTEXT,
    );
    expect(targets.deleteLocal).toEqual(['feat', 'synced', 'pushed']);
    expect(targets.deleteRemote).toEqual(['synced', 'pushed']);
  });

  test('offers nothing while the default branch is unknown', () => {
    const targets = branchCleanupTargets([local('feat')], NO_SUMMARIES, {
      ...CONTEXT,
      defaultBranch: null,
    });
    expect(targets.deleteLocal).toEqual([]);
  });

  test('lists every worktree at the commit to copy its path, even ones it never removes', () => {
    const targets = branchCleanupTargets(
      [local('wt-free'), local('wt-running'), local('feat')],
      NO_SUMMARIES,
      { ...CONTEXT, defaultBranch: null },
    );
    expect(targets.worktrees).toEqual([
      { branch: 'wt-free', worktreePath: '/wt/free' },
      { branch: 'wt-running', worktreePath: '/wt/running' },
    ]);
  });
});
