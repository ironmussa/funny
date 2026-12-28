import { describe, test, expect } from 'bun:test';

import type { Thread } from '@funny/shared';

import { buildThread } from '@/data/threads/testing';
import {
  canDeleteWhileBusy,
  isReadOnlyThread,
  isWorktreeMissing,
  rowReportsMissingWorktree,
  runsInSandbox,
  sandboxSetupFailed,
  canConvertToWorktree,
  canDoGitOps,
  canFetchGitStatus,
  canLoadGitHistory,
  canForkAndRewindCode,
  canRewindCode,
  canShowPowerline,
  canCommentShare,
  canSteerShare,
  canViewGitShare,
  getSidebarBucket,
  getThreadRoute,
  isAutomatedThread,
  isScratch,
  showsInSidebar,
} from '@/lib/thread-variant';

function makeThread(overrides: Partial<Thread> = {}): Thread {
  return buildThread({
    id: 't-1',
    projectId: 'p-1',
    title: 'Test',
    status: 'idle',
    ...overrides,
  });
}

describe('isScratch', () => {
  test('returns false for normal threads', () => {
    expect(isScratch(makeThread({ isScratch: false }))).toBe(false);
    expect(isScratch(makeThread())).toBe(false);
  });

  test('returns true when isScratch is set', () => {
    expect(isScratch(makeThread({ isScratch: true }))).toBe(true);
  });

  test('returns false for null/undefined', () => {
    expect(isScratch(null)).toBe(false);
    expect(isScratch(undefined)).toBe(false);
  });
});

describe('canDoGitOps / canShowPowerline / canFetchGitStatus', () => {
  test('allow git for normal threads', () => {
    const thread = makeThread({ isScratch: false });
    expect(canDoGitOps(thread)).toBe(true);
    expect(canShowPowerline(thread)).toBe(true);
    expect(canFetchGitStatus(thread)).toBe(true);
  });

  test('block git for scratch threads', () => {
    const thread = makeThread({ isScratch: true });
    expect(canDoGitOps(thread)).toBe(false);
    expect(canShowPowerline(thread)).toBe(false);
    expect(canFetchGitStatus(thread)).toBe(false);
  });

  test('block git when thread is missing', () => {
    expect(canDoGitOps(null)).toBe(false);
    expect(canShowPowerline(undefined)).toBe(false);
    expect(canFetchGitStatus(null)).toBe(false);
  });
});

describe('canLoadGitHistory', () => {
  test('allows git history for normal threads with a project', () => {
    expect(canLoadGitHistory(makeThread({ projectId: 'p-1', isScratch: false }))).toBe(true);
  });

  test('blocks git history for scratch or projectless threads', () => {
    expect(canLoadGitHistory(makeThread({ projectId: '', isScratch: true }))).toBe(false);
    expect(canLoadGitHistory(makeThread({ projectId: '', isScratch: false }))).toBe(false);
  });

  test('waits for a worktree thread until its worktree exists', () => {
    // Right after creation the worktree is still being prepared and the
    // runner refuses git reads ("Worktree thread … has no worktreePath").
    expect(canLoadGitHistory(makeThread({ mode: 'worktree', worktreePath: undefined }))).toBe(
      false,
    );
    expect(canLoadGitHistory(makeThread({ mode: 'worktree', worktreePath: '/wt/feature' }))).toBe(
      true,
    );
    expect(
      canLoadGitHistory(
        makeThread({ mode: 'worktree', worktreePath: undefined, runtime: 'sandbox' }),
      ),
    ).toBe(true);
  });

  test('waits for a thread being created until the server confirms it', () => {
    // The server answers "Thread not found" to a git read before then.
    expect(canLoadGitHistory({ ...makeThread(), optimistic: true })).toBe(false);
  });

  test('blocks git history when thread is missing', () => {
    expect(canLoadGitHistory(null)).toBe(false);
    expect(canLoadGitHistory(undefined)).toBe(false);
  });
});

describe('rewind capabilities', () => {
  test.each(['claude', 'codex', 'gemini'] as const)(
    'allows a checkpointed %s thread to rewind and fork-and-rewind',
    (provider) => {
      const thread = makeThread({ provider, fileCheckpointingEnabled: true });

      expect(canRewindCode(thread)).toBe(true);
      expect(canForkAndRewindCode(thread)).toBe(true);
    },
  );

  test('requires a captured checkpoint', () => {
    const thread = makeThread({ provider: 'claude', fileCheckpointingEnabled: false });

    expect(canRewindCode(thread)).toBe(false);
    expect(canForkAndRewindCode(thread)).toBe(false);
  });
});

describe('canConvertToWorktree', () => {
  test('allows local non-scratch threads', () => {
    expect(canConvertToWorktree(makeThread({ mode: 'local', isScratch: false }))).toBe(true);
  });

  test('blocks scratch threads', () => {
    expect(canConvertToWorktree(makeThread({ mode: 'local', isScratch: true }))).toBe(false);
  });

  test('blocks threads already in worktree mode', () => {
    expect(canConvertToWorktree(makeThread({ mode: 'worktree', isScratch: false }))).toBe(false);
  });

  test('returns false for null/undefined', () => {
    expect(canConvertToWorktree(null)).toBe(false);
    expect(canConvertToWorktree(undefined)).toBe(false);
  });
});

describe('getThreadRoute', () => {
  test('routes scratch threads under /scratch/:id', () => {
    expect(getThreadRoute(makeThread({ id: 'abc', isScratch: true }))).toBe('/scratch/abc');
  });

  test('routes project threads under /projects/:pid/threads/:id', () => {
    expect(getThreadRoute(makeThread({ id: 't-2', projectId: 'proj-9', isScratch: false }))).toBe(
      '/projects/proj-9/threads/t-2',
    );
  });
});

describe('canSteerShare / canViewGitShare (thread-sharing-steer)', () => {
  const OWNER = 'owner-1';
  const SHAREE = 'ana-2';

  test('owner can always steer + view git, regardless of level field', () => {
    const t = makeThread({ userId: OWNER });
    expect(canSteerShare(t, OWNER)).toBe(true);
    expect(canViewGitShare(t, OWNER)).toBe(true);
  });

  test('a steer sharee can steer + view git', () => {
    const t = makeThread({ userId: OWNER, viewerShareLevel: 'steer' });
    expect(canSteerShare(t, SHAREE)).toBe(true);
    expect(canViewGitShare(t, SHAREE)).toBe(true);
  });

  test('a view sharee can NOT steer or view git', () => {
    const t = makeThread({ userId: OWNER, viewerShareLevel: 'view' });
    expect(canSteerShare(t, SHAREE)).toBe(false);
    expect(canViewGitShare(t, SHAREE)).toBe(false);
  });

  test('a sharee with no loaded level (list-only thread) can NOT steer', () => {
    const t = makeThread({ userId: OWNER });
    expect(canSteerShare(t, SHAREE)).toBe(false);
  });

  test('returns false for null thread or missing user', () => {
    expect(canSteerShare(null, SHAREE)).toBe(false);
    expect(canSteerShare(makeThread({ userId: OWNER, viewerShareLevel: 'steer' }), null)).toBe(
      false,
    );
  });
});

describe('canCommentShare (viewer < commenter < editor)', () => {
  const OWNER = 'owner-1';
  const SHAREE = 'ana-2';

  test('owner can always comment', () => {
    expect(canCommentShare(makeThread({ userId: OWNER }), OWNER)).toBe(true);
  });

  test('commenter and editor (steer) sharees can comment', () => {
    expect(
      canCommentShare(makeThread({ userId: OWNER, viewerShareLevel: 'comment' }), SHAREE),
    ).toBe(true);
    expect(canCommentShare(makeThread({ userId: OWNER, viewerShareLevel: 'steer' }), SHAREE)).toBe(
      true,
    );
  });

  test('a view-only sharee can NOT comment', () => {
    expect(canCommentShare(makeThread({ userId: OWNER, viewerShareLevel: 'view' }), SHAREE)).toBe(
      false,
    );
    // No loaded level (list-only) → also false.
    expect(canCommentShare(makeThread({ userId: OWNER }), SHAREE)).toBe(false);
  });
});

describe('getSidebarBucket', () => {
  test('returns scratch bucket for scratch threads', () => {
    expect(getSidebarBucket(makeThread({ isScratch: true }))).toBe('scratch');
  });

  test('returns project bucket for normal threads', () => {
    expect(getSidebarBucket(makeThread({ isScratch: false }))).toBe('project');
  });

  test('defaults to project for null/undefined', () => {
    expect(getSidebarBucket(null)).toBe('project');
    expect(getSidebarBucket(undefined)).toBe('project');
  });
});

describe('sandbox threads (thread-sandboxes)', () => {
  test('sandboxSetupFailed only for a failed sandbox thread that never started', () => {
    const failed = { runtime: 'sandbox', status: 'failed', sessionId: null };
    expect(sandboxSetupFailed(failed)).toBe(true);
    expect(sandboxSetupFailed({ ...failed, sessionId: 'sess-1' })).toBe(false);
    expect(sandboxSetupFailed({ ...failed, status: 'completed' })).toBe(false);
    expect(sandboxSetupFailed({ ...failed, runtime: 'local' })).toBe(false);
    // Its agent ran in a sandbox that was lost: the conversation stays on screen.
    expect(sandboxSetupFailed({ ...failed, contextRecoveryReason: 'sandbox-lost' })).toBe(false);
    expect(sandboxSetupFailed(null)).toBe(false);
  });

  test('runsInSandbox only for the sandbox runtime', () => {
    expect(runsInSandbox({ runtime: 'sandbox' })).toBe(true);
    expect(runsInSandbox({ runtime: 'local' })).toBe(false);
    expect(runsInSandbox(undefined)).toBe(false);
  });

  test('a busy sandbox thread can be deleted (its machine goes with it); a local one cannot', () => {
    expect(canDeleteWhileBusy({ runtime: 'sandbox' })).toBe(true);
    expect(canDeleteWhileBusy({ runtime: 'local' })).toBe(false);
  });
});

describe('showsInSidebar', () => {
  test('a thread sent to the backlog and never started is not listed', () => {
    expect(showsInSidebar(makeThread({ status: 'idle', stage: 'backlog', source: 'web' }))).toBe(
      false,
    );
  });

  test('a started, planning or forked thread is listed; an archived one is not', () => {
    expect(showsInSidebar(makeThread({ status: 'running', stage: 'in_progress' }))).toBe(true);
    expect(showsInSidebar(makeThread({ status: 'idle', stage: 'planning' }))).toBe(true);
    expect(
      showsInSidebar(makeThread({ status: 'idle', stage: 'backlog', parentThreadId: 't0' })),
    ).toBe(true);
    expect(showsInSidebar(makeThread({ status: 'completed', archived: true }))).toBe(false);
  });
});

describe('isAutomatedThread', () => {
  test("factory and automation threads are automated, a person's thread is not", () => {
    expect(isAutomatedThread(makeThread({ source: 'factory' }))).toBe(true);
    expect(isAutomatedThread(makeThread({ automationId: 'a1' }))).toBe(true);
    // List rows of an automation run carry only `source` (no `automationId`).
    expect(isAutomatedThread(makeThread({ source: 'automation' }))).toBe(true);
    expect(isAutomatedThread(makeThread({}))).toBe(false);
  });
});

describe('isReadOnlyThread', () => {
  test('only a thread the server says is read-only', () => {
    expect(isReadOnlyThread(makeThread({ readOnly: true }))).toBe(true);
    expect(isReadOnlyThread(makeThread({ readOnly: false }))).toBe(false);
    expect(isReadOnlyThread(makeThread({}))).toBe(false);
    expect(isReadOnlyThread(null)).toBe(false);
  });
});

describe('isWorktreeMissing', () => {
  test('a worktree thread whose status says its checkout is gone', () => {
    const worktree = makeThread({ mode: 'worktree' });
    expect(isWorktreeMissing(worktree, { worktreeMissing: true })).toBe(true);
    expect(isWorktreeMissing(worktree, { worktreeMissing: false })).toBe(false);
    expect(isWorktreeMissing(worktree, undefined)).toBe(false);
  });

  test('never a local or scratch thread', () => {
    expect(isWorktreeMissing(makeThread({ mode: 'local' }), { worktreeMissing: true })).toBe(false);
    expect(
      isWorktreeMissing(makeThread({ mode: 'worktree', isScratch: true }), {
        worktreeMissing: true,
      }),
    ).toBe(false);
  });

  test('a worktree funny removed, whose path it cleared, whatever the git status says', () => {
    const cleaned = makeThread({ mode: 'worktree', worktreePath: undefined, status: 'completed' });
    expect(isWorktreeMissing(cleaned, undefined)).toBe(true);
    expect(isWorktreeMissing(cleaned, { worktreeMissing: false })).toBe(true);
    // Its row in the lists keeps its git state: the removal was expected.
    expect(rowReportsMissingWorktree(cleaned, undefined)).toBe(false);
  });

  test('not while the worktree is being prepared, nor for a sandbox thread', () => {
    const cleared = { mode: 'worktree', worktreePath: undefined } as const;
    expect(isWorktreeMissing(makeThread({ ...cleared, status: 'setting_up' }), null)).toBe(false);
    expect(isWorktreeMissing(makeThread({ ...cleared, status: 'idle' }), null)).toBe(false);
    expect(
      isWorktreeMissing(makeThread({ ...cleared, status: 'completed', runtime: 'sandbox' }), null),
    ).toBe(false);
  });

  test('a done thread takes no message either, but its row does not report it', () => {
    const done = makeThread({ mode: 'worktree', stage: 'done', worktreePath: '/wt/gone' });
    expect(isWorktreeMissing(done, { worktreeMissing: true })).toBe(true);
    expect(rowReportsMissingWorktree(done, { worktreeMissing: true })).toBe(false);
    const review = { ...done, stage: 'review' as const };
    expect(rowReportsMissingWorktree(review, { worktreeMissing: true })).toBe(true);
  });
});
