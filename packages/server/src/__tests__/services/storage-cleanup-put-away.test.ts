/**
 * The archive / Done worktree cleanup's decisions before it asks the runner
 * (issue #594): a factory run's worktree is the factory's, a thread started
 * again or moved elsewhere keeps its worktree.
 */
import { describe, expect, mock, test } from 'bun:test';

import { DEFAULT_WORKTREE_CLEANUP_POLICY } from '@funny/shared/worktree-cleanup';

import {
  createPutAwayCleanup,
  type PutAwayDeps,
  type PutAwayThreadRow,
} from '../../services/storage-cleanup/archived-or-done-thread.js';

const WORKSPACE = { id: 't1', projectId: 'p1', worktreePath: '/wt/t1', branch: 'feature' };

function deps(row: PutAwayThreadRow, overrides: Partial<PutAwayDeps> = {}) {
  const post = mock<PutAwayDeps['post']>(async () => ({
    ok: true as const,
    body: JSON.stringify({
      removed: [{ path: '/wt/t1', threadId: 't1', triggers: ['thread-done'], branchDeleted: true }],
      kept: [],
      orphaned: [],
    }),
  }));
  const forget = mock<PutAwayDeps['forget']>(async () => {});
  const all: PutAwayDeps = {
    readThread: async () => row,
    threadsUsingWorktree: async () => ['t1'],
    isFactoryThread: async () => false,
    getPolicy: async () => ({ ...DEFAULT_WORKTREE_CLEANUP_POLICY, removeOnDone: true }),
    getProjectOverride: async () => ({ mode: 'inherit' }),
    post,
    forget,
    recordKept: async () => {},
    ...overrides,
  };
  return { run: createPutAwayCleanup(all), post, forget };
}

const done: PutAwayThreadRow = {
  archived: false,
  stage: 'done',
  status: 'completed',
  worktreePath: '/wt/t1',
  busy: false,
};

describe('createPutAwayCleanup', () => {
  test('removes a Done thread worktree and forgets it', async () => {
    const { run, post, forget } = deps(done);
    expect(await run({ userId: 'u1', workspace: WORKSPACE, event: 'done' })).toBe('removed');
    expect(post).toHaveBeenCalledTimes(1);
    expect(forget).toHaveBeenCalledWith('u1', 't1', true);
  });

  test("a factory run's worktree is kept", async () => {
    const { run, post } = deps(done, { isFactoryThread: async () => true });
    expect(await run({ userId: 'u1', workspace: WORKSPACE, event: 'done' })).toBe('managed');
    expect(post).not.toHaveBeenCalled();
  });

  test('a thread started again before the cleanup keeps its worktree', async () => {
    const { run, post } = deps({ ...done, status: 'running' });
    expect(await run({ userId: 'u1', workspace: WORKSPACE, event: 'done' })).toBe('moved-back');
    expect(post).not.toHaveBeenCalled();
  });

  test('a thread with a running job or pending watcher keeps its worktree', async () => {
    const { run, post } = deps({ ...done, busy: true });
    expect(await run({ userId: 'u1', workspace: WORKSPACE, event: 'done' })).toBe('moved-back');
    expect(post).not.toHaveBeenCalled();
  });

  test('a thread moved out of Done while the settings were read keeps its worktree', async () => {
    let reads = 0;
    const { run, post } = deps(done, {
      readThread: async () => (++reads === 1 ? done : { ...done, stage: 'review' }),
    });
    expect(await run({ userId: 'u1', workspace: WORKSPACE, event: 'done' })).toBe('moved-back');
    expect(post).not.toHaveBeenCalled();
  });

  test('a Done thread archived meanwhile is left to the archive option', async () => {
    const { run } = deps({ ...done, archived: true });
    expect(await run({ userId: 'u1', workspace: WORKSPACE, event: 'done' })).toBe('moved-back');
  });
});
