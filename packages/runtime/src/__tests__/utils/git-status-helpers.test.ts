import { describe, test, expect, vi, beforeEach, mock } from 'bun:test';

import { mocked } from '@funny/test-kit';

mock.module('@funny/core/git', () => ({
  getPRForBranch: vi.fn(async () => null),
  getCurrentBranch: vi.fn(),
}));

import { getCurrentBranch } from '@funny/core/git';
import type { GitSyncState } from '@funny/shared';
import { ok, okAsync } from 'neverthrow';

import type { HandlerServiceContext } from '../../services/handlers/types.js';
import {
  changedCheckouts,
  computeBranchKey,
  emitGitStatusForThread,
} from '../../utils/git-status-helpers.js';

function makeCtx(overrides: Partial<HandlerServiceContext> = {}): HandlerServiceContext {
  return {
    getThread: vi.fn(async () => ({
      id: 't-1',
      projectId: 'p-1',
      userId: 'u-1',
      mode: 'local',
      branch: 'main',
      worktreePath: null,
      baseBranch: 'main',
      mergedAt: null,
    })),
    getProject: vi.fn(async () => ({ id: 'p-1', path: '/repo' })),
    getGitStatusSummary: vi.fn(() =>
      okAsync({
        dirtyFileCount: 0,
        unpushedCommitCount: 0,
        unpulledCommitCount: 0,
        hasRemoteBranch: true,
        isMergedIntoBase: false,
        linesAdded: 0,
        linesDeleted: 0,
      }),
    ),
    deriveGitSyncState: vi.fn((): GitSyncState => 'clean'),
    emitToUser: vi.fn(),
    updateThread: vi.fn(async () => undefined),
    log: vi.fn(),
    dequeueMessage: vi.fn(),
    enqueueMessage: vi.fn(),
    queueCount: vi.fn(),
    peekMessage: vi.fn(),
    hasRunningJob: vi.fn(async () => false),
    isTurnOpen: vi.fn(() => false),
    startAgent: vi.fn(),
    broadcast: vi.fn(),
    insertMessage: vi.fn(async () => 'msg-1'),
    insertComment: vi.fn(),
    saveThreadEvent: vi.fn(),
    ...overrides,
  };
}

describe('computeBranchKey', () => {
  test('a sandbox thread never shares the project checkout key', () => {
    expect(
      computeBranchKey({ id: 't-box', projectId: 'p-1', mode: 'local', runtime: 'sandbox' }),
    ).toBe('sb:t-box');
    expect(
      computeBranchKey({
        id: 't-box',
        projectId: 'p-1',
        mode: 'local',
        branch: 'main',
        runtime: 'sandbox',
      }),
    ).toBe('sb:t-box');
  });

  test('groups local threads on the same branch', () => {
    expect(
      computeBranchKey({
        id: 't-1',
        projectId: 'p-1',
        mode: 'local',
        branch: 'main',
      }),
    ).toBe('p-1:main');
  });

  test('uses unique key per worktree thread', () => {
    expect(
      computeBranchKey({
        id: 't-2',
        projectId: 'p-1',
        mode: 'worktree',
        branch: 'feature/x',
        worktreePath: '/wt/x',
      }),
    ).toBe('wt:p-1:feature/x:t-2');
  });

  test('uses thread id for merged threads without branch', () => {
    expect(
      computeBranchKey({
        id: 't-3',
        projectId: 'p-1',
        branch: null,
        worktreePath: null,
        baseBranch: 'main',
        mergedAt: '2025-01-01T00:00:00.000Z',
      }),
    ).toBe('tid:t-3');
  });
});

describe('changedCheckouts', () => {
  const thread = { id: 't1', projectId: 'p1', branch: 'main' };
  test.each([
    ['a local thread', { mode: 'local' }, ['p1:root']],
    ['a worktree thread', { mode: 'worktree', worktreePath: '/wt/x/' }, ['p1:/wt/x']],
    ['a sandbox thread', { mode: 'local', runtime: 'sandbox' }, ['sandbox:t1']],
    ['a worktree not made yet', { mode: 'worktree' }, []],
    ['a scratch thread', { mode: 'local', isScratch: true }, []],
  ])('%s', (_name, place, keys) => {
    expect(changedCheckouts({ ...thread, ...place }, 'files')).toEqual(
      keys.map((key) => ({ key, changed: ['files'] })),
    );
  });
});

describe('emitGitStatusForThread', () => {
  beforeEach(() => {
    mocked(getCurrentBranch).mockResolvedValue(ok('main'));
  });

  test('returns early when cwd is missing', async () => {
    const ctx = makeCtx();

    await emitGitStatusForThread({ threadId: 't-1', userId: 'u-1' }, ctx);

    expect(ctx.getGitStatusSummary).not.toHaveBeenCalled();
    expect(ctx.emitToUser).not.toHaveBeenCalled();
  });

  test('emits git:status payload for a valid thread', async () => {
    const ctx = makeCtx();

    await emitGitStatusForThread(
      { threadId: 't-1', userId: 'u-1', cwd: '/repo', detectBranchDrift: false },
      ctx,
    );

    expect(ctx.getGitStatusSummary).toHaveBeenCalledWith('/repo', 'main', '/repo', {
      fresh: true,
    });
    expect(ctx.emitToUser).toHaveBeenCalledWith(
      'u-1',
      expect.objectContaining({
        type: 'git:status',
        threadId: 't-1',
      }),
    );
  });

  test('names the folder beside its status', async () => {
    const ctx = makeCtx();
    await emitGitStatusForThread({ threadId: 't-1', userId: 'u-1', cwd: '/repo' }, ctx);
    expect(mocked(ctx.emitToUser).mock.calls).toEqual([
      [
        'u-1',
        {
          type: 'git:status',
          threadId: 't-1',
          data: {
            checkouts: [{ key: 'p-1:root', changed: ['files', 'commits'] }],
            statuses: [
              expect.objectContaining({
                threadId: 't-1',
                branchKey: 'p-1:main',
                state: 'clean',
                dirtyFileCount: 0,
                linesAdded: 0,
              }),
            ],
          },
        },
      ],
    ]);
  });

  test('updates branch when drift detection finds a checkout change', async () => {
    mocked(getCurrentBranch).mockResolvedValue(ok('feature/checkout'));
    const ctx = makeCtx({
      getThread: vi.fn(async () => ({
        id: 't-1',
        projectId: 'p-1',
        userId: 'u-1',
        mode: 'local',
        branch: 'main',
        worktreePath: null,
        baseBranch: 'main',
      })),
    });

    await emitGitStatusForThread(
      { threadId: 't-1', userId: 'u-1', cwd: '/repo', detectBranchDrift: true },
      ctx,
    );

    expect(ctx.updateThread).toHaveBeenCalledWith('t-1', { branch: 'feature/checkout' });
    expect(ctx.emitToUser).toHaveBeenCalledWith(
      'u-1',
      expect.objectContaining({
        type: 'thread:updated',
        data: { branch: 'feature/checkout' },
      }),
    );
  });

  const worktreeThread = {
    id: 't-wt',
    projectId: 'p-1',
    userId: 'u-1',
    mode: 'worktree',
    branch: 'funny/hola-abc',
    worktreePath: '/wt/hola',
    baseBranch: 'main',
  };

  test('a worktree thread follows a branch renamed in its own checkout, without a tool call', async () => {
    mocked(getCurrentBranch).mockResolvedValue(ok('funny/ui-polish'));
    const ctx = makeCtx({ getThread: vi.fn(async () => worktreeThread) });

    await emitGitStatusForThread(
      { threadId: 't-wt', userId: 'u-1', worktreePath: '/wt/hola' },
      ctx,
    );

    expect(getCurrentBranch).toHaveBeenCalledWith('/wt/hola');
    expect(ctx.updateThread).toHaveBeenCalledWith('t-wt', { branch: 'funny/ui-polish' });
  });

  test("an event from before the worktree was ready does not give the thread the project's branch", async () => {
    mocked(getCurrentBranch).mockImplementation((cwd: string) =>
      okAsync(cwd === '/wt/t-1' ? 'feature' : 'main'),
    );
    const ctx = makeCtx({
      getThread: vi.fn(async () => ({
        id: 't-1',
        projectId: 'p-1',
        userId: 'u-1',
        mode: 'worktree',
        branch: 'feature',
        worktreePath: '/wt/t-1',
        baseBranch: 'main',
        mergedAt: null,
      })),
    });
    await emitGitStatusForThread(
      { threadId: 't-1', userId: 'u-1', worktreePath: null, cwd: '/repo' },
      ctx,
    );
    expect(ctx.updateThread).not.toHaveBeenCalled();
    expect(ctx.getGitStatusSummary).toHaveBeenCalledWith('/wt/t-1', 'main', '/repo', {
      fresh: true,
    });
  });

  test('a detached HEAD in a worktree keeps the stored branch', async () => {
    mocked(getCurrentBranch).mockResolvedValue(ok('HEAD'));
    const ctx = makeCtx({ getThread: vi.fn(async () => worktreeThread) });

    await emitGitStatusForThread(
      { threadId: 't-wt', userId: 'u-1', worktreePath: '/wt/hola' },
      ctx,
    );

    expect(ctx.updateThread).not.toHaveBeenCalled();
  });

  test('a local thread keeps its branch without its own checkout as evidence', async () => {
    mocked(getCurrentBranch).mockResolvedValue(ok('feature/sibling'));
    const ctx = makeCtx();

    await emitGitStatusForThread({ threadId: 't-1', userId: 'u-1', cwd: '/repo' }, ctx);

    expect(ctx.updateThread).not.toHaveBeenCalled();
  });
});
