// watchRepository: gitoxide's monitor on a linked worktree. Staging is seen
// every time (git renames index.lock over index), edits that are not staged
// are not, and close() stops the native monitor. Skipped without the native
// monitor, so it never passes as a no-op.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import { getNativeGit, nativeRepositoryMonitorCount } from '../git/native.js';
import { executeSync } from '../git/process.js';
import { watchRepository, type RepositoryChange } from '../git/repository-monitor.js';

const TMP = resolve(tmpdir(), 'core-repository-monitor-' + Date.now());
const MAIN = resolve(TMP, 'main');
const WT = resolve(TMP, 'wt');

function git(cwd: string, ...args: string[]): void {
  executeSync('git', args, { cwd });
}

const available = getNativeGit()?.monitorRepository !== undefined;

beforeAll(() => {
  mkdirSync(MAIN, { recursive: true });
  git(MAIN, 'init', '-b', 'master');
  git(MAIN, 'config', 'user.email', 'test@test.com');
  git(MAIN, 'config', 'user.name', 'Test');
  git(MAIN, 'commit', '--allow-empty', '-m', 'init');
  git(MAIN, 'worktree', 'add', '-b', 'feature', WT);
});

afterAll(() => rmSync(TMP, { recursive: true, force: true }));

/** The changes reported while `action` runs, after the monitor settled. */
async function changesDuring(
  changes: RepositoryChange[],
  action: () => void,
): Promise<RepositoryChange[]> {
  await new Promise((r) => setTimeout(r, 400));
  changes.length = 0;
  action();
  await new Promise((r) => setTimeout(r, 900));
  return [...changes];
}

describe.skipIf(!available)('watchRepository', () => {
  test('reports staging every time, commits, and not unstaged edits', async () => {
    const changes: RepositoryChange[] = [];
    const watch = watchRepository(WT, (change) => changes.push(change))._unsafeUnwrap();
    try {
      for (const name of ['a.txt', 'b.txt', 'c.txt']) {
        const seen = await changesDuring(changes, () => {
          writeFileSync(resolve(WT, name), name);
          git(WT, 'add', name);
        });
        expect(seen.some((c) => c.index)).toBe(true);
      }

      const edit = await changesDuring(changes, () => writeFileSync(resolve(WT, 'a.txt'), 'x'));
      expect(edit).toEqual([]);

      const commit = await changesDuring(changes, () => git(WT, 'commit', '-qam', 'abc'));
      expect(commit.some((c) => c.references)).toBe(true);

      // The main checkout's index is not this worktree's.
      const mainStage = await changesDuring(changes, () => {
        writeFileSync(resolve(MAIN, 'm.txt'), 'm');
        git(MAIN, 'add', 'm.txt');
      });
      expect(mainStage.some((c) => c.index)).toBe(false);
    } finally {
      watch.close();
    }
  }, 20_000);

  // git removes a ref's empty folder with it, as funny's own checkpoint pruning
  // does. The monitor used to call that a failure and stop watching for 5 s.
  test('a removed ref folder is not a failure, and watching goes on', async () => {
    const refs = ['m1', 'm2', 'm3', 'm4'].map((m) => `refs/funny/checkpoints/t1/${m}/worktree`);
    for (const ref of refs) git(MAIN, 'update-ref', ref, 'HEAD');
    const changes: RepositoryChange[] = [];
    const watch = watchRepository(MAIN, (change) => changes.push(change))._unsafeUnwrap();
    try {
      const removal = await changesDuring(changes, () => {
        for (const ref of refs) git(MAIN, 'update-ref', '-d', ref);
      });
      expect(removal.flatMap((c) => c.errors)).toEqual([]);
      expect(removal.some((c) => c.references)).toBe(true);

      const commit = await changesDuring(changes, () =>
        git(MAIN, 'commit', '--allow-empty', '-qm', 'after'),
      );
      expect(commit.some((c) => c.references)).toBe(true);
    } finally {
      watch.close();
    }
  }, 20_000);

  test('close() stops the native monitor', () => {
    const before = nativeRepositoryMonitorCount();
    const watch = watchRepository(MAIN, () => {})._unsafeUnwrap();
    expect(nativeRepositoryMonitorCount()).toBe(before + 1);
    watch.close();
    watch.close();
    expect(nativeRepositoryMonitorCount()).toBe(before);
  });

  test('a folder that is not a repository is an error', () => {
    expect(watchRepository(TMP, () => {}).isErr()).toBe(true);
  });
});
