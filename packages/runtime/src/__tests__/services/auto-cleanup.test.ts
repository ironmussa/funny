import { afterEach, describe, expect, mock, test } from 'bun:test';
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { forbidden } from '@funny/shared/errors';
import { ResultAsync, errAsync, okAsync } from 'neverthrow';

import {
  type AutoCleanupCandidate,
  type AutoCleanupDeps,
  type ScratchCleanupDeps,
  containsGitRepo,
  createAutoCleanup,
  createScratchCleanup,
} from '../../services/auto-cleanup.js';
import {
  sweepCaptures,
  sweepDownloads,
  sweepThreadReads,
} from '../../services/capture-retention.js';
import { admitTurn } from '../../services/thread-service/rewind-claims.js';
import { isWorktreeBeingRemoved, reserveForRemoval } from '../../services/worktree-reservations.js';

function candidate(overrides: Partial<AutoCleanupCandidate> = {}): AutoCleanupCandidate {
  return {
    threadId: 't1',
    worktreePath: '/wt/t1',
    branch: 'feature',
    triggers: [],
    conditional: [],
    keepLocalChanges: 'uncommitted',
    ...overrides,
  };
}

function deps(overrides: Partial<AutoCleanupDeps> = {}) {
  const cleanupWorkspace = mock<AutoCleanupDeps['cleanupWorkspace']>(() =>
    okAsync({ effects: [] }),
  );
  const all: Partial<AutoCleanupDeps> = {
    pathExists: () => true,
    checkWorktreePathInProject: () => null,
    protectedLocalChanges: () => okAsync(0),
    compareBranchWithDefault: () => okAsync({ commitsAhead: 2, mergedByAncestry: false }),
    getDefaultBranch: () => okAsync('main'),
    listOrphanWorktrees: () => okAsync(['/wt/orphan']),
    isMergedByPullRequest: async () => false,
    cleanupWorkspace,
    reserveRemoval: () => () => {},
    ...overrides,
  };
  return { run: createAutoCleanup(all).run, cleanupWorkspace };
}

const input = (candidates: AutoCleanupCandidate[], listOrphans = false) => ({
  userId: 'u1',
  projectId: 'p1',
  projectPath: '/repo',
  candidates,
  listOrphans,
});

describe('runAutoCleanup', () => {
  test('removes an inactive worktree and keeps its branch', async () => {
    const { run, cleanupWorkspace } = deps();
    const result = await run(input([candidate({ triggers: ['inactive'] })]));
    expect(result.removed).toEqual([
      { path: '/wt/t1', threadId: 't1', triggers: ['inactive'], branchDeleted: false },
    ]);
    expect(cleanupWorkspace.mock.calls[0][0]).toMatchObject({
      deleteBranch: false,
      reason: 'auto-cleanup',
    });
  });

  // Archive / Done asked for the cleanup while the thread was idle; a follow-up
  // started its agent during the slow checks, and the worktree was removed under it.
  test('keeps a worktree whose agent turn opened during the checks', async () => {
    let open = false;
    const { run, cleanupWorkspace } = deps({
      isMergedByPullRequest: async () => {
        open = true;
        return true;
      },
      reserveRemoval: (threadId: string) => (open && threadId === 't1' ? null : () => {}),
    });
    const result = await run(input([candidate({ conditional: ['merged-pr'] })]));
    expect(result.removed).toHaveLength(0);
    expect(result.kept[0]).toMatchObject({ threadId: 't1', reason: 'agent-running' });
    expect(cleanupWorkspace).not.toHaveBeenCalled();
  });

  // The turn check passed, then `cleanupWorkspace` awaited the target check and
  // the stop of processes before it removed the folder: a follow-up could start
  // its agent in the worktree during those waits.
  test('holds the thread through the removal, so no turn starts in the worktree', async () => {
    let releaseRemoval!: () => void;
    const removal = new Promise<void>((r) => (releaseRemoval = r));
    let removing!: () => void;
    const reachedRemoval = new Promise<void>((r) => (removing = r));
    const { run } = deps({
      reserveRemoval: (threadId: string) => reserveForRemoval(threadId, false),
      cleanupWorkspace: mock<AutoCleanupDeps['cleanupWorkspace']>(() => {
        removing();
        return ResultAsync.fromSafePromise(removal.then(() => ({ effects: [] })));
      }),
    });

    const cleaning = run(input([candidate({ triggers: ['inactive'] })]));
    await reachedRemoval;
    try {
      expect(isWorktreeBeingRemoved('t1')).toBe(true);
      // A follow-up arriving now is refused before it saves anything.
      expect(() => admitTurn('t1')).toThrow("The thread's worktree is being removed");
    } finally {
      releaseRemoval();
      await cleaning;
    }

    expect(isWorktreeBeingRemoved('t1')).toBe(false);
    admitTurn('t1')();
  });

  test('a turn open or preparing keeps the reservation from being taken', () => {
    expect(reserveForRemoval('t1', true)).toBeNull();
    const release = reserveForRemoval('t1', false);
    expect(release).not.toBeNull();
    // One removal at a time.
    expect(reserveForRemoval('t1', false)).toBeNull();
    release!();
    expect(isWorktreeBeingRemoved('t1')).toBe(false);
  });

  test('keeps a worktree with local changes the mode protects', async () => {
    const { run, cleanupWorkspace } = deps({ protectedLocalChanges: () => okAsync(3) });
    const result = await run(input([candidate({ triggers: ['inactive'] })]));
    expect(result.removed).toHaveLength(0);
    expect(result.kept[0]).toMatchObject({ reason: 'local-changes', detail: '3 local changes' });
    expect(cleanupWorkspace).not.toHaveBeenCalled();
  });

  test('a squash-merged pull request removes the worktree and its branch', async () => {
    const { run } = deps({ isMergedByPullRequest: async () => true });
    const result = await run(input([candidate({ conditional: ['merged-pr'] })]));
    expect(result.removed[0]).toMatchObject({ triggers: ['merged-pr'], branchDeleted: true });
  });

  test('an unmerged branch with commits is kept', async () => {
    const { run } = deps({ isMergedByPullRequest: async () => false });
    const result = await run(input([candidate({ conditional: ['merged-pr', 'no-commits'] })]));
    expect(result.kept[0].reason).toBe('not-merged');
  });

  test('no commits beyond the default branch removes it', async () => {
    const { run } = deps({
      compareBranchWithDefault: () => okAsync({ commitsAhead: 0, mergedByAncestry: true }),
    });
    const result = await run(input([candidate({ conditional: ['no-commits'] })]));
    expect(result.removed[0]).toMatchObject({ triggers: ['no-commits'], branchDeleted: true });
  });

  test('a path that is not one of the project worktrees is refused', async () => {
    const { run, cleanupWorkspace } = deps({
      checkWorktreePathInProject: () => forbidden('outside'),
    });
    const result = await run(input([candidate({ triggers: ['inactive'] })]));
    expect(result.kept[0].reason).toBe('not-a-worktree');
    expect(cleanupWorkspace).not.toHaveBeenCalled();
  });

  test('a deleted thread deletes the branch only when the member asked', async () => {
    const { run } = deps();
    const kept = await run(input([candidate({ triggers: ['thread-deleted'] })]));
    expect(kept.removed[0].branchDeleted).toBe(false);
    const asked = await run(
      input([candidate({ triggers: ['thread-deleted'], deleteBranch: true })]),
    );
    expect(asked.removed[0].branchDeleted).toBe(true);
  });

  test('an archived or Done thread removes its branch and records its own reason', async () => {
    const { run, cleanupWorkspace } = deps();
    const archived = await run(
      input([candidate({ triggers: ['thread-archived'], deleteBranch: true })]),
    );
    expect(archived.removed[0]).toMatchObject({
      triggers: ['thread-archived'],
      branchDeleted: true,
    });
    expect(cleanupWorkspace.mock.calls[0][0]).toMatchObject({
      deleteBranch: true,
      reason: 'thread-archived',
    });
    await run(input([candidate({ triggers: ['thread-done'], deleteBranch: true })]));
    expect(cleanupWorkspace.mock.calls[1][0]).toMatchObject({ reason: 'thread-done' });
  });

  test('an archived thread with local changes keeps its worktree', async () => {
    const { run, cleanupWorkspace } = deps({ protectedLocalChanges: () => okAsync(1) });
    const result = await run(
      input([candidate({ triggers: ['thread-archived'], deleteBranch: true })]),
    );
    expect(result.kept[0]).toMatchObject({ reason: 'local-changes' });
    expect(cleanupWorkspace).not.toHaveBeenCalled();
  });

  test('a failed check keeps the worktree', async () => {
    const { run } = deps({
      protectedLocalChanges: () => errAsync({ message: 'git failed' } as never),
    });
    const result = await run(input([candidate({ triggers: ['inactive'] })]));
    expect(result.kept[0]).toMatchObject({ reason: 'failed', detail: 'git failed' });
  });

  test('orphans are listed, never removed', async () => {
    const { run, cleanupWorkspace } = deps();
    const result = await run(input([], true));
    expect(result.orphaned).toEqual(['/wt/orphan']);
    expect(cleanupWorkspace).not.toHaveBeenCalled();
  });
});

describe('scratch cleanup', () => {
  function scratch(overrides: Partial<Parameters<typeof createScratchCleanup>[0]> = {}) {
    const remove = mock<ScratchCleanupDeps['removeScratchWorkspace']>(() =>
      okAsync({ effects: [] }),
    );
    const run = createScratchCleanup({
      getThread: async () => undefined,
      isScratchThread: (t) => !!t.isScratch,
      scratchPathFor: (userId, threadId) => `/scratch/${userId}/${threadId}`,
      pathExists: () => true,
      containsGitRepo: async () => false,
      removeScratchWorkspace: remove,
      ...overrides,
    });
    return { run, remove };
  }

  test('removes the folder derived from the caller, never one named in the request', async () => {
    const { run, remove } = scratch();
    const result = await run({
      userId: 'u1',
      candidates: [{ threadId: 's1', triggers: ['inactive'] }],
    });
    expect(result.removed[0].path).toBe('/scratch/u1/s1');
    expect(remove.mock.calls[0][0]).toMatchObject({
      scratchPath: '/scratch/u1/s1',
      reason: 'auto-cleanup',
    });
  });

  test('keeps a folder holding a Git repository', async () => {
    const { run, remove } = scratch({ containsGitRepo: async () => true });
    const result = await run({ userId: 'u1', candidates: [{ threadId: 's1', triggers: [] }] });
    expect(result.kept[0].reason).toBe('contains-git-repo');
    expect(remove).not.toHaveBeenCalled();
  });

  test("never touches another user's thread", async () => {
    const { run, remove } = scratch({
      getThread: async () => ({ userId: 'u2', isScratch: true }),
    });
    await run({ userId: 'u1', candidates: [{ threadId: 's1', triggers: [] }] });
    expect(remove).not.toHaveBeenCalled();
  });
});

describe('file system helpers', () => {
  let root: string;
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  test('containsGitRepo finds a nested repository, not one in node_modules', async () => {
    root = await mkdtemp(join(tmpdir(), 'cleanup-test-'));
    await mkdir(join(root, 'node_modules', 'pkg', '.git'), { recursive: true });
    expect(await containsGitRepo(root)).toBe(false);
    await mkdir(join(root, 'clone', '.git'), { recursive: true });
    expect(await containsGitRepo(root)).toBe(true);
  });

  test('sweepCaptures removes expired captures and stale recording folders only', async () => {
    root = await mkdtemp(join(tmpdir(), 'capture-test-'));
    const now = Date.now();
    const old = (now - 20 * 24 * 60 * 60 * 1000) / 1000;
    const assets = join(root, 'funny-u1');
    await mkdir(join(assets, 'shots'), { recursive: true });
    await writeFile(join(assets, 'shots', 'old.png'), 'x');
    await writeFile(join(assets, 'new.png'), 'x');
    await utimes(join(assets, 'shots', 'old.png'), old, old);
    const recording = join(root, 'funny-recording-abc');
    await mkdir(recording);
    await utimes(recording, old, old);
    const unrelated = join(root, 'other');
    await mkdir(unrelated);
    await writeFile(join(unrelated, 'old.txt'), 'x');
    await utimes(join(unrelated, 'old.txt'), old, old);

    const outcome = await sweepCaptures({ root, now, retentionDays: 14 });

    expect(outcome.filesRemoved).toBe(1);
    expect(await stat(join(assets, 'new.png'))).toBeTruthy();
    expect(await stat(join(assets, 'shots')).catch(() => null)).toBeNull();
    expect(await stat(recording).catch(() => null)).toBeNull();
    expect(await stat(join(unrelated, 'old.txt'))).toBeTruthy();
  });

  test('retention 0 keeps captures forever', async () => {
    root = await mkdtemp(join(tmpdir(), 'capture-test-'));
    const old = (Date.now() - 400 * 24 * 60 * 60 * 1000) / 1000;
    await mkdir(join(root, 'funny-u1'));
    await writeFile(join(root, 'funny-u1', 'a.png'), 'x');
    await utimes(join(root, 'funny-u1', 'a.png'), old, old);
    const outcome = await sweepCaptures({ root, retentionDays: 0 });
    expect(outcome.filesRemoved).toBe(0);
  });

  test('sweepDownloads removes expired browser downloads and keeps the user folders', async () => {
    root = await mkdtemp(join(tmpdir(), 'downloads-test-'));
    const now = Date.now();
    const old = (now - 10 * 24 * 60 * 60 * 1000) / 1000;
    const user = join(root, 'a1b2');
    await mkdir(user);
    await writeFile(join(user, 'old.csv'), 'x');
    await writeFile(join(user, 'new.csv'), 'x');
    await utimes(join(user, 'old.csv'), old, old);

    const outcome = await sweepDownloads({ root, now, retentionDays: 7 });

    expect(outcome.filesRemoved).toBe(1);
    expect(await stat(join(user, 'new.csv'))).toBeTruthy();
    expect(await stat(join(user, 'old.csv')).catch(() => null)).toBeNull();
    expect(await stat(user)).toBeTruthy();
    expect(
      (await sweepDownloads({ root, now: now + 400 * 86_400_000, retentionDays: 0 })).filesRemoved,
    ).toBe(0);
  });

  test('sweepThreadReads removes a snapshot a day after it was written, and its folder', async () => {
    root = await mkdtemp(join(tmpdir(), 'thread-reads-test-'));
    const now = Date.now();
    const old = (now - 25 * 60 * 60 * 1000) / 1000;
    for (const thread of ['old', 'new']) {
      await mkdir(join(root, 'u1', thread), { recursive: true });
      await writeFile(join(root, 'u1', thread, 'full.md'), 'x');
    }
    await utimes(join(root, 'u1', 'old', 'full.md'), old, old);

    expect(await sweepThreadReads({ root, now })).toEqual({ filesRemoved: 1, dirsRemoved: 1 });
    expect(await stat(join(root, 'u1', 'new', 'full.md'))).toBeTruthy();
    expect(await stat(join(root, 'u1', 'old')).catch(() => null)).toBeNull();
  });
});
