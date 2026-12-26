process.env.FUNNY_DISABLE_NATIVE_GIT = '1';

import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, resolve } from 'path';

import { checkedOutBranches } from '../git/branch-uncommitted-stats.js';
import {
  getBranchUncommittedStats,
  getStatusSummary,
  invalidateStatusCache,
  resolveBranchWorktreePath,
} from '../git/index.js';
import { executeSync, gitWrite } from '../git/process.js';
import { uncommittedStatsCache } from '../git/uncommitted-stats-cache.js';

const TMP = resolve(tmpdir(), 'core-branch-uncommitted-stats-' + Date.now());
const repo = resolve(TMP, 'repo');
const featTree = resolve(TMP, 'feat-tree');
const cleanTree = resolve(TMP, 'clean-tree');
const detachedTree = resolve(TMP, 'detached-tree');

function git(args: string[], cwd = repo) {
  return executeSync('git', args, { cwd }).stdout.trim();
}

function writeLines(dir: string, file: string, lines: number) {
  writeFileSync(
    resolve(dir, file),
    Array.from({ length: lines }, (_, i) => `line ${i}`).join('\n') + '\n',
  );
}

beforeAll(() => {
  mkdirSync(repo, { recursive: true });
  git(['init']);
  git(['config', 'user.email', 'test@test.com']);
  git(['config', 'user.name', 'Test']);
  git(['branch', '-M', 'main']);
  writeLines(repo, 'base.txt', 4);
  git(['add', '.']);
  git(['commit', '-m', 'base']);
  git(['branch', 'not-checked-out']);

  // The main checkout: one tracked line changed, one untracked file of 2 lines.
  writeFileSync(resolve(repo, 'base.txt'), 'line 0\nchanged\nline 2\nline 3\n');
  writeLines(repo, 'new.txt', 2);

  // A linked worktree with a staged file and an unstaged deletion.
  git(['worktree', 'add', '-b', 'feat', featTree]);
  writeLines(featTree, 'staged.txt', 3);
  git(['add', 'staged.txt'], featTree);
  writeFileSync(resolve(featTree, 'base.txt'), 'line 0\n');

  // A clean linked worktree, and a detached one with changes (no branch).
  git(['worktree', 'add', '-b', 'clean', cleanTree]);
  git(['worktree', 'add', '--detach', detachedTree]);
  writeLines(detachedTree, 'loose.txt', 5);
});

afterAll(() => rmSync(TMP, { recursive: true, force: true }));

describe('getBranchUncommittedStats', () => {
  it('reports each checked-out branch with the uncommitted lines of its worktree', async () => {
    const stats = (await getBranchUncommittedStats(repo))._unsafeUnwrap();
    const byBranch = new Map(stats.map((entry) => [entry.branch, entry]));
    expect([...byBranch.keys()].sort()).toEqual(['feat', 'main']);
    expect(byBranch.get('main')).toMatchObject({
      isCurrent: true,
      filesChanged: 2,
      linesAdded: 3,
      linesDeleted: 1,
    });
    expect(byBranch.get('feat')).toMatchObject({
      isCurrent: false,
      filesChanged: 2,
      linesAdded: 3,
      linesDeleted: 3,
    });
    expect(basename(byBranch.get('feat')!.worktreePath)).toBe('feat-tree');
  });

  it('agrees with the git status the WIP row shows for the same checkout', async () => {
    for (const dir of [repo, featTree]) {
      const status = (await getStatusSummary(dir))._unsafeUnwrap();
      const stats = (await getBranchUncommittedStats(dir))._unsafeUnwrap();
      const current = stats.find((entry) => entry.isCurrent);
      expect(current).toMatchObject({
        filesChanged: status.dirtyFileCount,
        linesAdded: status.linesAdded,
        linesDeleted: status.linesDeleted,
      });
    }
  });

  it('asked from a linked worktree, marks that worktree as the current checkout', async () => {
    const stats = (await getBranchUncommittedStats(featTree))._unsafeUnwrap();
    expect(stats.find((entry) => entry.isCurrent)?.branch).toBe('feat');
    expect(stats.find((entry) => entry.branch === 'main')?.isCurrent).toBe(false);
  });

  it('keeps only the listed branches when a list is given', async () => {
    const stats = (
      await getBranchUncommittedStats(repo, ['feat', 'not-checked-out', '--evil'])
    )._unsafeUnwrap();
    expect(stats.map((entry) => entry.branch)).toEqual(['feat']);
  });

  it('with onChanged, serves the last stats while it scans again, but never past a write', async () => {
    const tree = resolve(TMP, 'cached-tree');
    git(['worktree', 'add', '-b', 'cached', tree]);
    const ask = async (onChanged = () => {}) =>
      (await getBranchUncommittedStats(repo, ['cached'], { onChanged }))._unsafeUnwrap()[0]
        ?.linesAdded;

    writeLines(tree, 'edit.txt', 1);
    expect(await ask()).toBe(1);

    // An edit funny did not make: the last answer first, then the notice.
    writeLines(tree, 'edit.txt', 2);
    await Bun.sleep(1_050);
    const changed = Promise.withResolvers<void>();
    expect(await ask(changed.resolve)).toBe(1);
    await changed.promise;
    expect(await ask()).toBe(2);

    // A git write through funny in that worktree: the next answer waits.
    writeLines(tree, 'edit.txt', 3);
    await gitWrite(['add', '-A'], { cwd: tree });
    expect(await ask()).toBe(3);

    // So does a change the caller announces.
    writeLines(tree, 'edit.txt', 4);
    invalidateStatusCache(tree);
    expect(await ask()).toBe(4);
  });

  // Regression (#776): the notice did not say which checkout changed, so its
  // reader asked for all of them and each one was scanned a second time.
  it('a change in one worktree does not scan the others again when its notice is followed', async () => {
    const branches = ['many-a', 'many-b', 'many-c'];
    for (const branch of branches) git(['worktree', 'add', '-b', branch, resolve(TMP, branch)]);
    const scans: string[] = [];
    const read = uncommittedStatsCache.get;
    const spy = spyOn(uncommittedStatsCache, 'get').mockImplementation((checkout, options) =>
      read(checkout, {
        ...options,
        lookup: () => {
          scans.push(basename(checkout));
          return options.lookup();
        },
      }),
    );
    try {
      const changed = Promise.withResolvers<unknown>();
      const onChanged = (branch?: unknown) => changed.resolve(branch);
      await getBranchUncommittedStats(repo, branches, { onChanged });
      writeLines(resolve(TMP, 'many-b'), 'edit.txt', 2);
      await Bun.sleep(1_050);
      scans.length = 0;

      // The last stats at once, and one scan of each checkout in the background.
      await getBranchUncommittedStats(repo, branches, { onChanged });
      const named = await changed.promise;
      await Bun.sleep(1_050);
      expect(scans.toSorted()).toEqual(branches);

      // The notice is followed as the graph does: all of them when none is named.
      const asked = typeof named === 'string' ? [named] : branches;
      const stats = (await getBranchUncommittedStats(repo, asked, { onChanged }))._unsafeUnwrap();
      expect(stats.map((entry) => [entry.branch, entry.linesAdded])).toEqual([['many-b', 2]]);
      // Its background scan started; the others', if any, right after it.
      while (scans.filter((checkout) => checkout === 'many-b').length < 2) await Bun.sleep(10);
      await Bun.sleep(300);
      expect(scans.toSorted()).toEqual(['many-a', 'many-b', 'many-b', 'many-c']);
      expect(named).toBe('many-b');
    } finally {
      spy.mockRestore();
    }
  });

  it('resolves the worktree path for a checked-out branch and null for others', async () => {
    const featPath = (await resolveBranchWorktreePath(repo, 'feat'))._unsafeUnwrap();
    expect(featPath).not.toBeNull();
    expect(basename(featPath!)).toBe('feat-tree');
    const missing = (await resolveBranchWorktreePath(repo, 'not-checked-out'))._unsafeUnwrap();
    expect(missing).toBeNull();
  });
});

describe('checkedOutBranches', () => {
  it('skips detached and bare entries and keeps a branch once', () => {
    const entries = [
      { path: '/a', commit: '1', branch: 'main' },
      { path: '/b', commit: '2' },
      { path: '/c', commit: '3', branch: 'feat' },
      { path: '/d', commit: '4', branch: 'feat' },
    ];
    expect(checkedOutBranches(entries).map((entry) => entry.path)).toEqual(['/a', '/c']);
    expect(checkedOutBranches(entries, ['feat']).map((entry) => entry.path)).toEqual(['/c']);
    expect(checkedOutBranches(entries, []).map((entry) => entry.path)).toEqual(['/a', '/c']);
  });
});
