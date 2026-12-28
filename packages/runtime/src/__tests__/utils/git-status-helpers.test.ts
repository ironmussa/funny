import { afterEach, describe, test, expect, vi, beforeEach, mock } from 'bun:test';

import { mocked, waitFor } from '@funny/test-kit';

mock.module('@funny/core/git', () => ({
  getPRForBranch: vi.fn(async () => null),
  getCurrentBranch: vi.fn(),
}));

const lookupPRForBranch = vi.fn();
mock.module('../../services/pr-lookup-source.js', () => ({
  lookupPRForBranch,
  lookupPRsForBranches: vi.fn(),
  listRepoPRs: vi.fn(),
}));

import { getCurrentBranch, type BranchPRInfo } from '@funny/core/git';
import type { GitSyncState } from '@funny/shared';
import { processError } from '@funny/shared/errors';
import { errAsync, ok, okAsync, ResultAsync } from 'neverthrow';

import { log } from '../../lib/logger.js';
import type { HandlerServiceContext } from '../../services/handlers/types.js';
import {
  getPRInfoCached,
  resetPRInfoCacheForTests,
  setPRBatchWindowForTests,
} from '../../services/pr-info-cache.js';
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

// Regression (#849): the local counts waited for GitHub's answer.
describe('emitGitStatusForThread and the pull request of the branch', () => {
  const PR: BranchPRInfo = {
    prNumber: 7,
    prUrl: 'https://github.com/o/r/pull/7',
    prState: 'OPEN',
  };
  const thread = {
    id: 't-1',
    projectId: 'p-1',
    userId: 'u-1',
    mode: 'local',
    branch: 'feat',
    worktreePath: null,
    baseBranch: 'main',
  };
  const counts = {
    dirtyFileCount: 3,
    unpushedCommitCount: 1,
    unpulledCommitCount: 0,
    hasRemoteBranch: true,
    isMergedIntoBase: false,
    linesAdded: 12,
    linesDeleted: 4,
  };
  const context = (overrides: Partial<HandlerServiceContext> = {}) =>
    makeCtx({
      getThread: vi.fn(async () => thread),
      getGitStatusSummary: vi.fn(() => okAsync(counts)),
      ...overrides,
    });
  const refresh = (ctx: HandlerServiceContext) =>
    emitGitStatusForThread({ threadId: 't-1', userId: 'u-1', cwd: '/repo' }, ctx);
  const sent = (ctx: HandlerServiceContext) =>
    mocked(ctx.emitToUser).mock.calls.map(([, event]) => event.data);
  /** A lookup GitHub answers when the test says so. */
  function heldLookup() {
    const { promise, resolve } = Promise.withResolvers<BranchPRInfo | null>();
    lookupPRForBranch.mockReturnValueOnce(ResultAsync.fromSafePromise(promise));
    return resolve;
  }

  beforeEach(() => {
    resetPRInfoCacheForTests();
    setPRBatchWindowForTests(null);
    lookupPRForBranch.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The branch had this answer, which has expired since. */
  async function expiredAnswer(pr: BranchPRInfo | null, minutes = 6): Promise<void> {
    vi.useFakeTimers();
    lookupPRForBranch.mockReturnValueOnce(okAsync(pr));
    await getPRInfoCached('/repo', 'feat');
    vi.advanceTimersByTime(minutes * 60_000);
    lookupPRForBranch.mockClear();
  }

  test('sends the local counts and settles while GitHub never answers', async () => {
    heldLookup();
    const ctx = context();

    const outcome = await Promise.race([
      refresh(ctx).then(() => 'settled'),
      Bun.sleep(500).then(() => 'waiting for GitHub'),
    ]);

    expect(outcome).toBe('settled');
    expect(sent(ctx)).toEqual([
      {
        checkouts: [{ key: 'p-1:root', changed: ['files', 'commits'] }],
        statuses: [expect.objectContaining({ threadId: 't-1', ...counts })],
      },
    ]);
  });

  test('brings the pull request in a message of its own', async () => {
    const answer = heldLookup();
    const ctx = context();
    const refreshed = refresh(ctx);
    await Promise.race([refreshed, Bun.sleep(100)]);
    answer(PR);
    await refreshed;
    await waitFor(() => expect(ctx.emitToUser).toHaveBeenCalledTimes(2));

    const [first, second] = sent(ctx);
    expect(first.prOnly).toBeUndefined();
    expect(first.statuses[0].prNumber).toBeUndefined();
    expect(second).toEqual({
      statuses: [
        expect.objectContaining({ threadId: 't-1', branchKey: 'p-1:feat', ...counts, ...PR }),
      ],
      prOnly: true,
    });
  });

  test('keeps an expired pull request until the answer clears it', async () => {
    await expiredAnswer(PR);
    const answer = heldLookup();
    const ctx = context();
    const refreshed = refresh(ctx);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(sent(ctx)).toMatchObject([{ statuses: [{ ...counts, ...PR }] }]);

    answer(null);
    await refreshed;
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(sent(ctx)).toHaveLength(2);
    expect(sent(ctx)[1]).toMatchObject({ prOnly: true, statuses: [{ prNumber: undefined }] });
  });

  test('a failed lookup sends nothing more and keeps the last known pull request', async () => {
    await expiredAnswer(PR);
    lookupPRForBranch.mockReturnValue(errAsync(processError('gh failed', 1, 'rate limit')));
    const ctx = context();
    await refresh(ctx);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    await refresh(ctx);
    expect(sent(ctx)).toMatchObject([{ statuses: [PR] }, { statuses: [PR] }]);
    expect(sent(ctx).some((data) => data.prOnly)).toBe(false);
  });

  test.each([
    ['never asked about', async () => {}, true],
    ['answered too long ago to show', () => expiredAnswer(PR, 40), true],
    ['known to have none', () => expiredAnswer(null), undefined],
  ])('says whether the pull request is unknown: a branch %s', async (_name, given, unknown) => {
    await given();
    heldLookup();
    const ctx = context();
    void refresh(ctx);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(sent(ctx)).toHaveLength(1);
    expect(sent(ctx)[0].statuses[0].prNumber).toBeUndefined();
    expect(sent(ctx)[0].statuses[0].prUnknown).toBe(unknown);
  });

  test('an answer that cannot be sent is logged with its thread and error as fields', async () => {
    const warn = vi.spyOn(log, 'warn');
    lookupPRForBranch.mockReturnValueOnce(okAsync(PR));
    const getThread = vi.fn(async () => thread);
    const ctx = context({ getThread });
    getThread.mockResolvedValueOnce(thread).mockRejectedValueOnce(new Error('server away'));
    await refresh(ctx);
    await waitFor(() =>
      expect(warn).toHaveBeenCalledWith('Could not send the pull request of a thread', {
        namespace: 'git-status',
        threadId: 't-1',
        error: 'server away',
      }),
    );
    warn.mockRestore();
  });

  test('a fresh answer needs no lookup and no second message', async () => {
    lookupPRForBranch.mockReturnValueOnce(okAsync(PR));
    await getPRInfoCached('/repo', 'feat');
    const ctx = context();
    await refresh(ctx);
    await Bun.sleep(5);
    expect(lookupPRForBranch).toHaveBeenCalledTimes(1);
    expect(sent(ctx)).toMatchObject([{ statuses: [PR] }]);
  });

  test('an answer about a branch the thread has left is not shown on its new one', async () => {
    const answer = heldLookup();
    let branch = 'feat';
    const ctx = context({ getThread: vi.fn(async () => ({ ...thread, branch })) });
    const refreshed = refresh(ctx);
    await Promise.race([refreshed, Bun.sleep(100)]);
    branch = 'other';
    answer(PR);
    await refreshed;
    await Bun.sleep(5);
    expect(sent(ctx)).toHaveLength(1);
    expect(sent(ctx)[0].statuses[0].prNumber).toBeUndefined();
  });
});
