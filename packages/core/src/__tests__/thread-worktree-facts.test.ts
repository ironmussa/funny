process.env.FUNNY_DISABLE_NATIVE_GIT = '1';

import { afterAll, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import { executeSync } from '../git/process.js';
import {
  forgetThreadHead,
  isCommitInBase,
  readThreadWorktreeFacts,
  recordThreadHead,
  recreateBranch,
} from '../git/thread-worktree-facts.js';
import { createWorktree } from '../git/worktree.js';

setDefaultTimeout(60_000);

const TMP = resolve(tmpdir(), 'core-thread-worktree-facts-' + Date.now());
let count = 0;
let repo = '';

function git(args: string[], cwd = repo) {
  return executeSync('git', args, { cwd, reject: false }).stdout.trim();
}

function commit(file: string, cwd = repo, content = `${file}\n`) {
  writeFileSync(resolve(cwd, file), content);
  git(['add', file], cwd);
  git(['commit', '-m', file], cwd);
  return git(['rev-parse', 'HEAD'], cwd);
}

/** A worktree of `branch` (new, from main) with one commit, whose folder is then deleted by hand. */
async function deletedWorktree(threadId: string, branch: string) {
  const path = (await createWorktree(repo, branch, 'main'))._unsafeUnwrap();
  const sha = commit(`${branch.replace('/', '-')}.txt`, path);
  (await recordThreadHead(path, threadId))._unsafeUnwrap();
  rmSync(path, { recursive: true, force: true });
  return { path, sha };
}

beforeEach(() => {
  repo = resolve(TMP, `t-${++count}`, 'project');
  mkdirSync(repo, { recursive: true });
  git(['init', '-b', 'main']);
  git(['config', 'user.email', 't@t.com']);
  git(['config', 'user.name', 'T']);
  git(['config', 'gc.auto', '0']);
  commit('base.txt');
});

afterAll(() => rmSync(TMP, { recursive: true, force: true }));

describe('readThreadWorktreeFacts', () => {
  test('a checkout that exists is present', async () => {
    const path = (await createWorktree(repo, 'feat/a', 'main'))._unsafeUnwrap();
    const facts = (
      await readThreadWorktreeFacts(repo, { threadId: 't1', worktreePath: path, branch: 'feat/a' })
    )._unsafeUnwrap();
    expect(facts.checkoutExists).toBe(true);
  });

  test('folder deleted by hand, branch kept: the branch and its head are known', async () => {
    const { path, sha } = await deletedWorktree('t2', 'feat/b');
    const facts = (
      await readThreadWorktreeFacts(repo, {
        threadId: 't2',
        worktreePath: path,
        branch: 'feat/b',
        baseBranch: 'main',
      })
    )._unsafeUnwrap();
    expect(facts).toMatchObject({
      checkoutExists: false,
      localBranchExists: true,
      headCommit: sha,
      commitExists: true,
    });
  });

  test('a cleared path (funny removed the worktree): the branch and the head are still read', async () => {
    const { sha } = await deletedWorktree('t9', 'feat/cleared');
    const facts = (
      await readThreadWorktreeFacts(repo, {
        threadId: 't9',
        worktreePath: null,
        branch: 'feat/cleared',
        baseBranch: 'main',
      })
    )._unsafeUnwrap();
    expect(facts).toMatchObject({
      checkoutExists: false,
      localBranchExists: true,
      headCommit: sha,
    });
  });

  test('branch squash-merged into main and deleted: in base', async () => {
    const { path } = await deletedWorktree('t3', 'feat/c');
    git(['worktree', 'prune']);
    git(['merge', '--squash', 'feat/c']);
    git(['commit', '-m', 'squash feat/c']);
    git(['branch', '-D', 'feat/c']);
    const facts = (
      await readThreadWorktreeFacts(repo, {
        threadId: 't3',
        worktreePath: path,
        branch: 'feat/c',
        baseBranch: 'main',
      })
    )._unsafeUnwrap();
    expect(facts).toMatchObject({ localBranchExists: false, commitExists: true, inBase: true });
  });

  test('branch deleted without merging: not in base, still recoverable', async () => {
    const { path, sha } = await deletedWorktree('t4', 'feat/d');
    git(['worktree', 'prune']);
    git(['branch', '-D', 'feat/d']);
    const facts = (
      await readThreadWorktreeFacts(repo, {
        threadId: 't4',
        worktreePath: path,
        branch: 'feat/d',
        baseBranch: 'main',
      })
    )._unsafeUnwrap();
    expect(facts).toMatchObject({ headCommit: sha, commitExists: true, inBase: false });
  });

  test('nothing recorded and no registration: no head commit', async () => {
    const path = (await createWorktree(repo, 'feat/e', 'main'))._unsafeUnwrap();
    rmSync(path, { recursive: true, force: true });
    git(['worktree', 'prune']);
    git(['branch', '-D', 'feat/e']);
    const facts = (
      await readThreadWorktreeFacts(repo, {
        threadId: 't5',
        worktreePath: path,
        branch: 'feat/e',
        baseBranch: 'main',
      })
    )._unsafeUnwrap();
    expect(facts).toMatchObject({ headCommit: null, commitExists: false, inBase: false });
  });

  test('a stale registration still names the commit when nothing was recorded', async () => {
    const path = (await createWorktree(repo, 'feat/f', 'main'))._unsafeUnwrap();
    const sha = commit('f.txt', path);
    rmSync(path, { recursive: true, force: true });
    const facts = (
      await readThreadWorktreeFacts(repo, { threadId: 't6', worktreePath: path, branch: 'feat/f' })
    )._unsafeUnwrap();
    expect(facts.headCommit).toBe(sha);
  });
});

describe('isCommitInBase', () => {
  test('ancestor, squash and unmerged', async () => {
    const base = git(['rev-parse', 'HEAD']);
    git(['checkout', '-q', '-b', 'side']);
    const side = commit('side.txt');
    git(['checkout', '-q', 'main']);
    expect(await isCommitInBase(repo, base, 'main')).toBe(true);
    expect(await isCommitInBase(repo, side, 'main')).toBe(false);
    git(['merge', '--squash', 'side']);
    git(['commit', '-m', 'squash']);
    expect(await isCommitInBase(repo, side, 'main')).toBe(true);
  });
});

describe('restore helpers', () => {
  test('a worktree is created again at its old path on its branch', async () => {
    const { path, sha } = await deletedWorktree('t7', 'feat/g');
    const restored = (
      await createWorktree(repo, 'feat/g', 'main', undefined, {
        reuseExistingBranch: true,
        worktreePath: path,
      })
    )._unsafeUnwrap();
    expect(restored).toBe(path);
    expect(git(['rev-parse', 'HEAD'], path)).toBe(sha);
  });

  test('a path outside the worktree base is refused', async () => {
    const outside = resolve(TMP, 'elsewhere');
    const result = await createWorktree(repo, 'feat/h', 'main', undefined, {
      worktreePath: outside,
    });
    expect(result.isErr()).toBe(true);
    expect(existsSync(outside)).toBe(false);
  });

  test('a deleted branch is recreated at its recorded commit', async () => {
    const { sha } = await deletedWorktree('t8', 'feat/i');
    git(['worktree', 'prune']);
    git(['branch', '-D', 'feat/i']);
    (await recreateBranch(repo, 'feat/i', sha))._unsafeUnwrap();
    expect(git(['rev-parse', 'feat/i'])).toBe(sha);
    expect((await recreateBranch(repo, 'feat/i', sha)).isErr()).toBe(true);
  });

  test('forgetThreadHead drops the recorded head', async () => {
    await deletedWorktree('t9', 'feat/j');
    (await forgetThreadHead(repo, 't9'))._unsafeUnwrap();
    expect(git(['rev-parse', '--verify', '--quiet', 'refs/funny/thread-heads/t9'])).toBe('');
  });
});
