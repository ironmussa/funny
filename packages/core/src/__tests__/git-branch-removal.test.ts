process.env.FUNNY_DISABLE_NATIVE_GIT = '1';

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import { branchRemovalFacts, checkoutOfBranch, deleteRemoteBranch } from '../git/index.js';
import { executeSync } from '../git/process.js';

const TMP = resolve(tmpdir(), 'core-branch-removal-' + Date.now());
const origin = resolve(TMP, 'origin.git');
const repo = resolve(TMP, 'repo');
const featTree = resolve(TMP, 'feat-tree');

function git(args: string[], cwd = repo) {
  return executeSync('git', args, { cwd }).stdout.trim();
}

function commit(file: string, cwd = repo) {
  writeFileSync(resolve(cwd, file), `${file}\n`);
  git(['add', file], cwd);
  git(['commit', '-m', file], cwd);
}

beforeAll(() => {
  mkdirSync(origin, { recursive: true });
  executeSync('git', ['init', '--bare', '-b', 'main'], { cwd: origin });
  mkdirSync(repo, { recursive: true });
  git(['init', '-b', 'main']);
  git(['config', 'user.email', 'test@test.com']);
  git(['config', 'user.name', 'Test']);
  commit('base.txt');
  git(['remote', 'add', 'origin', origin]);
  git(['push', '-u', 'origin', 'main']);
  git(['remote', 'set-head', 'origin', 'main']);

  // merged: at main. unmerged: two commits main does not have, pushed.
  git(['branch', 'merged']);
  git(['checkout', '-b', 'unmerged']);
  commit('a.txt');
  commit('b.txt');
  git(['push', 'origin', 'unmerged']);
  git(['checkout', 'main']);
  // feat: checked out in a linked worktree.
  git(['worktree', 'add', '-b', 'feat', featTree]);
});

afterAll(() => rmSync(TMP, { recursive: true, force: true }));

describe('branchRemovalFacts', () => {
  it('a branch already in the default branch loses nothing', async () => {
    const facts = (await branchRemovalFacts(repo, 'merged'))._unsafeUnwrap();
    expect(facts).toEqual({
      branch: 'merged',
      exists: true,
      defaultBranch: 'main',
      unmergedCommits: 0,
      checkedOutAt: null,
      hasRemote: false,
    });
  });

  it('counts the commits only an unmerged branch has', async () => {
    const facts = (await branchRemovalFacts(repo, 'unmerged'))._unsafeUnwrap();
    expect(facts.unmergedCommits).toBe(2);
    expect(facts.hasRemote).toBe(true);
  });

  it('says where a branch is checked out', async () => {
    const facts = (await branchRemovalFacts(repo, 'feat'))._unsafeUnwrap();
    expect(facts.checkedOutAt).toContain('feat-tree');
  });

  it('a missing branch does not exist and loses nothing', async () => {
    const facts = (await branchRemovalFacts(repo, 'nope'))._unsafeUnwrap();
    expect(facts.exists).toBe(false);
    expect(facts.unmergedCommits).toBe(0);
  });

  it('refuses a name git would read as an option', async () => {
    expect((await branchRemovalFacts(repo, '--all')).isErr()).toBe(true);
  });
});

describe('checkoutOfBranch', () => {
  it('matches the branch line, not a branch whose name starts the same', () => {
    const porcelain = [
      'worktree /repo',
      'HEAD 1',
      'branch refs/heads/main',
      '',
      'worktree /wt/feat-2',
      'HEAD 2',
      'branch refs/heads/feat-2',
    ].join('\n');
    expect(checkoutOfBranch(porcelain, 'feat')).toBeNull();
    expect(checkoutOfBranch(porcelain, 'feat-2')).toBe('/wt/feat-2');
  });
});

describe('deleteRemoteBranch', () => {
  it('deletes the branch on origin, and a branch origin lacks is already gone', async () => {
    expect((await deleteRemoteBranch(repo, 'unmerged')).isOk()).toBe(true);
    expect(executeSync('git', ['branch', '--list', 'unmerged'], { cwd: origin }).stdout).toBe('');
    expect((await deleteRemoteBranch(repo, 'unmerged')).isOk()).toBe(true);
  });
});
