/**
 * One scan per folder answers every question about it (openspec
 * `git-repository-per-checkout`, spec `git-runtime-coordination`).
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';

import { setCheckoutScanListener } from '../git/checkout-scan.js';
import {
  deriveGitSyncState,
  getBranchUncommittedStats,
  getDiffSummary,
  getStatusSummary,
  invalidateCheckout,
  stageFiles,
} from '../git/index.js';
import { getNativeGit } from '../git/native.js';
import { executeSync } from '../git/process.js';

const nothing = () => {};
const asked = { onChanged: nothing };

let root: string;
let repo: string;
let scans: string[];

const git = (cwd: string, ...args: string[]) => executeSync('git', args, { cwd });
const write = (cwd: string, file: string, lines: number) =>
  writeFileSync(join(cwd, file), 'line\n'.repeat(lines));
const status = async (cwd = repo) => (await getStatusSummary(cwd))._unsafeUnwrap();
const files = async (cwd = repo) => (await getDiffSummary(cwd, asked))._unsafeUnwrap();
const lines = async (cwd = repo) =>
  (await getBranchUncommittedStats(cwd, undefined, asked))._unsafeUnwrap();

for (const mode of ['native', 'git CLI'] as const) {
  describe.skipIf(mode === 'native' && !getNativeGit())(`one scan per folder (${mode})`, () => {
    beforeEach(() => {
      if (mode === 'git CLI') process.env.FUNNY_DISABLE_NATIVE_GIT = '1';
      root = join(realpathSync(tmpdir()), `core-checkout-state-${process.pid}-${Date.now()}`);
      repo = join(root, 'repo');
      mkdirSync(repo, { recursive: true });
      git(repo, 'init', '-b', 'main');
      git(repo, 'config', 'user.email', 'test@test.com');
      git(repo, 'config', 'user.name', 'Test');
      write(repo, 'base.txt', 3);
      git(repo, 'add', '-A');
      git(repo, 'commit', '-m', 'init');
      invalidateCheckout();
      scans = [];
      setCheckoutScanListener((cwd) => {
        scans.push(basename(cwd));
        return nothing;
      });
    });

    afterEach(() => {
      setCheckoutScanListener(null);
      invalidateCheckout();
      delete process.env.FUNNY_DISABLE_NATIVE_GIT;
      rmSync(root, { recursive: true, force: true });
    });

    test('status, uncommitted lines and files asked together are one scan', async () => {
      write(repo, 'new.txt', 4);
      write(repo, 'base.txt', 5);
      const [summary, [branch], list] = await Promise.all([status(), lines(), files()]);
      expect(scans).toEqual(['repo']);
      expect(summary).toMatchObject({ dirtyFileCount: 2, linesAdded: 6, linesDeleted: 0 });
      expect(branch).toMatchObject({ filesChanged: 2, linesAdded: 6, linesDeleted: 0 });
      expect(list.files.map((f) => [f.path, f.additions])).toEqual([
        ['base.txt', 2],
        ['new.txt', 4],
      ]);
    });

    test('exclusions and limits are taken from the same scan', async () => {
      for (const name of ['a.log', 'b.txt', 'c.txt']) write(repo, name, 1);
      const [all, some] = await Promise.all([
        files(),
        getDiffSummary(repo, { ...asked, excludePatterns: ['*.log'], maxFiles: 1 }),
      ]);
      expect(all.total).toBe(3);
      expect(some._unsafeUnwrap()).toMatchObject({
        files: [{ path: 'b.txt' }],
        total: 2,
        truncated: true,
      });
      expect(scans).toEqual(['repo']);
    });

    test('a question after a write waits for a scan started after it', async () => {
      write(repo, 'new.txt', 1);
      const before = files();
      await stageFiles(repo, ['new.txt']);
      const after = await files();
      await before;
      expect(after.files).toMatchObject([{ path: 'new.txt', staged: true }]);
    });

    test('several questions after a write share the one new scan', async () => {
      write(repo, 'new.txt', 1);
      const before = files();
      await stageFiles(repo, ['new.txt']);
      scans.length = 0;
      const [list, summary] = await Promise.all([files(), status(), lines()]);
      await before;
      expect(list.files[0]?.staged).toBe(true);
      expect(summary.dirtyFileCount).toBe(1);
      expect(scans.length).toBeLessThanOrEqual(1);
    });

    test('each folder of a repository is scanned on its own', async () => {
      const tree = join(root, 'tree');
      git(repo, 'worktree', 'add', '-b', 'side', tree);
      write(tree, 'side.txt', 2);
      const [main, side] = await Promise.all([status(repo), status(tree)]);
      expect(scans.toSorted()).toEqual(['repo', 'tree']);
      expect([main.dirtyFileCount, side.dirtyFileCount]).toEqual([0, 1]);

      // A write in one leaves the other's answer.
      scans.length = 0;
      await stageFiles(tree, ['side.txt']);
      await Promise.all([status(repo), status(tree)]);
      expect(scans).toEqual(['tree']);
    });

    test('a caller that gives up does not take the scan from the others', async () => {
      write(repo, 'new.txt', 1);
      const gaveUp = await Promise.race([files(), Promise.resolve('gave up')]);
      expect(gaveUp).toBe('gave up');
      expect((await status()).dirtyFileCount).toBe(1);
      expect(scans).toEqual(['repo']);
    });

    test('everyone who was given an older scan is told, once, when it was wrong', async () => {
      const told: string[] = [];
      await Promise.all([
        getStatusSummary(repo, undefined, undefined, { onChanged: () => told.push('status') }),
        getDiffSummary(repo, { onChanged: () => told.push('files') }),
        getBranchUncommittedStats(repo, ['main'], { onChanged: (b) => told.push(b) }),
      ]);
      write(repo, 'base.txt', 4);
      await Bun.sleep(1_050);
      // The older scan at once, and a new one in the background.
      expect((await status()).dirtyFileCount).toBe(0);
      while (told.length < 3) await Bun.sleep(10);
      await Bun.sleep(50);
      expect(told.toSorted()).toEqual(['files', 'main', 'status']);
      expect((await status()).dirtyFileCount).toBe(1);
      expect(scans).toEqual(['repo', 'repo']);
    });

    // Regression: the native module called every pushed branch with work merged.
    test('a pushed branch with work of its own is pushed, not merged', async () => {
      const bare = join(root, 'bare.git');
      git(root, 'init', '--bare', bare);
      git(repo, 'remote', 'add', 'origin', bare);
      git(repo, 'checkout', '-b', 'work');
      write(repo, 'work.txt', 2);
      git(repo, 'add', '-A');
      git(repo, 'commit', '-m', 'work');
      git(repo, 'push', '-u', 'origin', 'work');
      const summary = (await getStatusSummary(repo, 'main', repo))._unsafeUnwrap();
      expect(deriveGitSyncState(summary)).toBe('pushed');
    });

    test('two bases compare the same folder with their own', async () => {
      git(repo, 'branch', 'old');
      write(repo, 'second.txt', 5);
      git(repo, 'add', '-A');
      git(repo, 'commit', '-m', 'second');
      git(repo, 'checkout', '-b', 'work');
      write(repo, 'third.txt', 7);
      git(repo, 'add', '-A');
      git(repo, 'commit', '-m', 'third');
      write(repo, 'base.txt', 4);
      const [near, far] = (
        await Promise.all([
          getStatusSummary(repo, 'main', repo),
          getStatusSummary(repo, 'old', repo),
        ])
      ).map((result) => result._unsafeUnwrap());
      expect(near).toMatchObject({
        unpushedCommitCount: 1,
        uncommitted: { linesAdded: 1, linesDeleted: 0 },
        againstBase: { linesAdded: 7, linesDeleted: 0 },
      });
      expect(far).toMatchObject({
        unpushedCommitCount: 2,
        uncommitted: { linesAdded: 1, linesDeleted: 0 },
        againstBase: { linesAdded: 12, linesDeleted: 0 },
      });
      expect(scans).toEqual(['repo']);
    });
  });
}
