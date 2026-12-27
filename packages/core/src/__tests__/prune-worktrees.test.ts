import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
/**
 * Integration tests for pruneOrphanWorktrees.
 * Creates a real git repo and worktrees, then tests cleanup.
 */
import { mkdirSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import { executeSync } from '../git/process.js';
import {
  createWorktree,
  getWorktreeBasePath,
  listOrphanWorktrees,
  pruneOrphanWorktrees,
} from '../git/worktree.js';

const TMP = resolve(tmpdir(), 'core-prune-wt-test-' + Date.now());

function initTestRepo(): string {
  const repoPath = resolve(TMP, 'project');
  mkdirSync(repoPath, { recursive: true });
  executeSync('git', ['init'], { cwd: repoPath });
  executeSync('git', ['config', 'user.email', 'test@test.com'], { cwd: repoPath });
  executeSync('git', ['config', 'user.name', 'Test'], { cwd: repoPath });
  writeFileSync(resolve(repoPath, 'README.md'), '# Test');
  executeSync('git', ['add', '.'], { cwd: repoPath });
  executeSync('git', ['commit', '-m', 'initial commit'], { cwd: repoPath });
  return repoPath;
}

describe('pruneOrphanWorktrees', () => {
  let repoPath: string;

  beforeEach(() => {
    mkdirSync(TMP, { recursive: true });
    repoPath = initTestRepo();
  });

  afterEach(() => {
    rmSync(TMP, { recursive: true, force: true });
  });

  test('returns 0 when no worktree base directory exists', async () => {
    const pruned = await pruneOrphanWorktrees(repoPath);
    expect(pruned.isOk()).toBe(true);
    expect(pruned._unsafeUnwrap()).toHaveLength(0);
  });

  test('returns 0 when all worktrees are registered', async () => {
    const result = await createWorktree(repoPath, 'test-branch-1');
    expect(result.isOk()).toBe(true);

    const pruned = await pruneOrphanWorktrees(repoPath);
    expect(pruned.isOk()).toBe(true);
    expect(pruned._unsafeUnwrap()).toHaveLength(0);
  });

  test('removes orphan directories not registered with git', async () => {
    // Create a legit worktree first to establish the base directory
    const result = await createWorktree(repoPath, 'legit-branch');
    expect(result.isOk()).toBe(true);

    // Create an orphan directory in the worktree base
    const base = getWorktreeBasePath(repoPath);
    const orphanPath = resolve(base, 'orphan-worktree');
    mkdirSync(orphanPath, { recursive: true });
    writeFileSync(resolve(orphanPath, 'dummy.txt'), 'stale');
    expect(existsSync(orphanPath)).toBe(true);

    const pruned = await pruneOrphanWorktrees(repoPath);
    expect(pruned.isOk()).toBe(true);
    expect(pruned._unsafeUnwrap()).toHaveLength(1);
    expect(existsSync(orphanPath)).toBe(false);
  });

  test('keeps the live worktrees of a project opened through a symbolic link', async () => {
    const linked = resolve(TMP, 'linked');
    mkdirSync(resolve(TMP, 'real'));
    symlinkSync(resolve(TMP, 'real'), linked, 'junction');
    const project = resolve(linked, 'project');
    executeSync('git', ['clone', '-q', repoPath, project]);
    const worktree = (await createWorktree(project, 'live-branch'))._unsafeUnwrap();
    writeFileSync(resolve(worktree, 'work.txt'), 'not committed');

    expect((await listOrphanWorktrees(project))._unsafeUnwrap()).toEqual([]);
    expect((await pruneOrphanWorktrees(project))._unsafeUnwrap()).toEqual([]);
    expect(existsSync(resolve(worktree, 'work.txt'))).toBe(true);
  });

  test('does not remove registered worktree directories', async () => {
    const result = await createWorktree(repoPath, 'keep-this-branch');
    expect(result.isOk()).toBe(true);
    const wtPath = result._unsafeUnwrap();

    expect(existsSync(wtPath)).toBe(true);

    const pruned = await pruneOrphanWorktrees(repoPath);
    expect(pruned.isOk()).toBe(true);
    expect(pruned._unsafeUnwrap()).toHaveLength(0);
    expect(existsSync(wtPath)).toBe(true);
  });

  test('skips a folder, and never removes one that became a worktree meanwhile', async () => {
    (await createWorktree(repoPath, 'legit-branch'))._unsafeUnwrap();
    const base = getWorktreeBasePath(repoPath);
    const orphans = [resolve(base, 'orphan-1'), resolve(base, 'orphan-2')];
    const skipped = resolve(base, 'skipped');
    for (const dir of [...orphans, skipped]) mkdirSync(dir);

    // While the first folder is being removed, the other becomes a worktree.
    let later = '';
    const pruned = await pruneOrphanWorktrees(repoPath, {
      skip: (dir) => dir === skipped,
      beforeRemove: async (dir) => {
        later = orphans.find((orphan) => orphan !== dir) ?? '';
        executeSync('git', ['worktree', 'add', '-b', 'later', later], { cwd: repoPath });
      },
    });

    expect(pruned._unsafeUnwrap()).toEqual(orphans.filter((dir) => dir !== later));
    expect(existsSync(resolve(later, 'README.md'))).toBe(true);
    expect(existsSync(skipped)).toBe(true);
  });

  test('handles multiple orphans', async () => {
    // Create base dir by creating a legit worktree
    const result = await createWorktree(repoPath, 'real-branch');
    expect(result.isOk()).toBe(true);

    const base = getWorktreeBasePath(repoPath);

    // Create 3 orphan directories
    for (let i = 0; i < 3; i++) {
      const orphan = resolve(base, `orphan-${i}`);
      mkdirSync(orphan, { recursive: true });
      writeFileSync(resolve(orphan, 'file.txt'), `orphan ${i}`);
    }

    const pruned = await pruneOrphanWorktrees(repoPath);
    expect(pruned.isOk()).toBe(true);
    expect(pruned._unsafeUnwrap()).toHaveLength(3);

    for (let i = 0; i < 3; i++) {
      expect(existsSync(resolve(base, `orphan-${i}`))).toBe(false);
    }
  });
});
