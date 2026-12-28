/**
 * One scan per folder answers every question about it (openspec
 * `git-repository-per-checkout`, spec `git-runtime-coordination`).
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';

import { setCheckoutScanListener } from '../git/checkout-scan.js';
import { getCheckoutScan } from '../git/checkout-state.js';
import {
  deriveGitSyncState,
  getBranchUncommittedStats,
  getDiffSummary,
  getStatusSummary,
  invalidateCheckout,
  stageFiles,
} from '../git/index.js';
import { getNativeGit, withHeavySlot } from '../git/native.js';
import { executeSync } from '../git/process.js';

const nothing = () => {};
const asked = { onChanged: nothing };

let root: string;
let repo: string;
let scans: string[];
/** Ends what a test held, also one that failed first. */
let held: (() => void)[] = [];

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
      for (const release of held) release();
      held = [];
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

    /** Keeps every slot scans need until `release`, so a scan asked meanwhile stays queued. */
    function holdScans(): () => void {
      const gate = Promise.withResolvers<void>();
      for (let slot = 0; slot < 16; slot++) void withHeavySlot(() => gate.promise);
      held.push(gate.resolve);
      return gate.resolve;
    }
    const refresh = () => getStatusSummary(repo, undefined, undefined, { fresh: true });
    /** A read of the list, and what it was told after. */
    async function readList() {
      const told: string[][] = [];
      const summary = await getDiffSummary(repo, {
        onChanged: (next) => told.push(next.files.map((file) => file.path)),
      });
      return { files: summary._unsafeUnwrap().files.map((file) => file.path), told };
    }

    /** The same, for a read that must not wait for the scan that is held. */
    const readAtOnce = () =>
      Promise.race([
        readList(),
        Bun.sleep(2_000).then(() => ({ files: ['waited for the scan'], told: [] })),
      ]);

    // Regression (#848): a status refresh dropped the last scan, so the Changes
    // list waited for the new one each time an agent edited the folder.
    test('a read during a status refresh gets the last list, and is told once of the new one', async () => {
      await files();
      write(repo, 'new.txt', 1);
      scans.length = 0;
      const release = holdScans();
      const refreshed = refresh();
      const read = await readAtOnce();
      expect(read).toEqual({ files: [], told: [] });
      expect(scans).toEqual([]);
      release();
      expect((await refreshed)._unsafeUnwrap().dirtyFileCount).toBe(1);
      await Bun.sleep(20);
      expect(read).toEqual({ files: [], told: [['new.txt']] });
      expect(scans).toEqual(['repo']);
      expect((await readList()).files).toEqual(['new.txt']);
    });

    test('a read during a status refresh is not told of the same list', async () => {
      write(repo, 'new.txt', 1);
      await files();
      const release = holdScans();
      const refreshed = refresh();
      const read = await readList();
      release();
      await refreshed;
      await Bun.sleep(20);
      expect(read).toEqual({ files: ['new.txt'], told: [] });
    });

    test('refreshes that follow each other tell a reader once, at the first that differs', async () => {
      await files();
      const release = holdScans();
      const first = refresh();
      const read = await readList();
      write(repo, 'new.txt', 1);
      const later = [refresh(), refresh()];
      release();
      // Each has a scan of its own, never one asked before it.
      for (const one of [first, ...later])
        expect((await one)._unsafeUnwrap().dirtyFileCount).toBe(1);
      await Bun.sleep(20);
      expect(read.told).toEqual([['new.txt']]);
      expect(scans).toEqual(['repo', 'repo', 'repo', 'repo']);
    });

    // A folder several agents work in may always have a newer scan asked for.
    test('a reader is told by a scan that a newer one is already waiting behind', async () => {
      await files();
      write(repo, 'new.txt', 1);
      // Scans alone: a status also compares the branch, in a slot of its own.
      const rescan = () => getCheckoutScan(repo, { fresh: true });
      const release = holdScans();
      const refreshed = rescan();
      const read = await readAtOnce();
      let releaseNext = nothing;
      let next: ReturnType<typeof rescan> | undefined;
      setCheckoutScanListener(() => () => {
        setCheckoutScanListener(null);
        releaseNext = holdScans();
        next = rescan();
      });
      release();
      await refreshed;
      await Bun.sleep(20);
      expect(read).toEqual({ files: [], told: [['new.txt']] });
      // What it is told of is what it reads, though the newer scan still waits.
      expect((await readAtOnce()).files).toEqual(['new.txt']);
      releaseNext();
      await next;
      expect(read.told).toHaveLength(1);
    });

    test.each([
      ['a git write', () => stageFiles(repo, ['new.txt'])],
      [
        'invalidateCheckout',
        async () => {
          git(repo, 'add', 'new.txt');
          invalidateCheckout(repo);
        },
      ],
    ])('a read after %s waits, also while a status refresh runs', async (_name, change) => {
      write(repo, 'new.txt', 1);
      await files();
      const release = holdScans();
      const refreshed = refresh();
      await change();
      let answered = false;
      const read = files().finally(() => (answered = true));
      await Bun.sleep(20);
      expect(answered).toBe(false);
      release();
      expect((await read).files).toMatchObject([{ path: 'new.txt', staged: true }]);
      expect((await refreshed).isOk()).toBe(true);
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
