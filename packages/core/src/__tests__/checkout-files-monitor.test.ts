// watchCheckoutFiles on a linked worktree: edits and new files are seen without
// staging them, what git ignores is not, and the folder limit is held. Skipped
// without the native monitor, so it never passes as a no-op.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import { watchCheckoutFiles, type CheckoutFilesWatch } from '../git/checkout-files-monitor.js';
import { getNativeGit, nativeCheckoutFilesMonitorCount } from '../git/native.js';
import { executeSync } from '../git/process.js';

const TMP = resolve(tmpdir(), 'core-checkout-files-' + Date.now());
const MAIN = resolve(TMP, 'main');
const WT = resolve(TMP, 'wt');

function git(cwd: string, ...args: string[]): void {
  executeSync('git', args, { cwd });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A settled watch on `cwd` with what it reported. */
async function watching(cwd: string, maxDirectories = 100) {
  const seen = { changes: 0, stopped: [] as string[] };
  const watch: CheckoutFilesWatch = watchCheckoutFiles(cwd, maxDirectories, {
    onChange: () => (seen.changes += 1),
    onStopped: (reason) => seen.stopped.push(reason),
  })._unsafeUnwrap();
  await wait(700);
  const changesDuring = async (action: () => void) => {
    seen.changes = 0;
    action();
    await wait(800);
    return seen.changes;
  };
  return { seen, watch, changesDuring };
}

beforeAll(() => {
  mkdirSync(resolve(MAIN, 'src/deep'), { recursive: true });
  git(MAIN, 'init', '-b', 'master');
  git(MAIN, 'config', 'user.email', 'test@test.com');
  git(MAIN, 'config', 'user.name', 'Test');
  writeFileSync(resolve(MAIN, '.gitignore'), '*.log\nnode_modules/\n');
  writeFileSync(resolve(MAIN, 'src/deep/a.txt'), 'a');
  writeFileSync(resolve(MAIN, 'kept.log'), 'tracked although ignored');
  git(MAIN, 'add', '.');
  git(MAIN, 'add', '-f', 'kept.log');
  git(MAIN, 'commit', '-m', 'init');
  git(MAIN, 'worktree', 'add', '-b', 'feature', WT);
});

afterAll(() => rmSync(TMP, { recursive: true, force: true }));

describe.skipIf(!getNativeGit()?.monitorCheckoutFiles)('watchCheckoutFiles', () => {
  test('starting is not a change; edits, new files and new folders are', async () => {
    const { seen, watch, changesDuring } = await watching(WT);
    try {
      expect(seen.changes).toBe(0);
      expect(
        await changesDuring(() => writeFileSync(resolve(WT, 'src/deep/a.txt'), 'b')),
      ).toBeGreaterThan(0);
      expect(await changesDuring(() => writeFileSync(resolve(WT, 'new.txt'), 'n'))).toBeGreaterThan(
        0,
      );
      expect(
        await changesDuring(() => {
          mkdirSync(resolve(WT, 'made/later'), { recursive: true });
          writeFileSync(resolve(WT, 'made/later/x.txt'), 'x');
        }),
      ).toBeGreaterThan(0);
      // The new folder is watched too.
      expect(
        await changesDuring(() => writeFileSync(resolve(WT, 'made/later/x.txt'), 'y')),
      ).toBeGreaterThan(0);
      // Another checkout of the repository is not this one.
      expect(await changesDuring(() => writeFileSync(resolve(MAIN, 'other.txt'), 'o'))).toBe(0);
    } finally {
      watch.close();
    }
  }, 20_000);

  test('what git ignores is not a change, unless it is tracked', async () => {
    const { watch, changesDuring } = await watching(WT);
    try {
      expect(await changesDuring(() => writeFileSync(resolve(WT, 'debug.log'), '1'))).toBe(0);
      expect(
        await changesDuring(() => {
          mkdirSync(resolve(WT, 'node_modules/pkg'), { recursive: true });
          writeFileSync(resolve(WT, 'node_modules/pkg/i.js'), '1');
        }),
      ).toBe(0);
      expect(
        await changesDuring(() => writeFileSync(resolve(WT, 'kept.log'), 'edited')),
      ).toBeGreaterThan(0);
    } finally {
      watch.close();
    }
  }, 20_000);

  test('too many tracked folders are refused before watching', () => {
    const listener = { onChange: () => {}, onStopped: () => {} };
    expect(watchCheckoutFiles(WT, 2, listener).isErr()).toBe(true);
  });

  test('too many untracked folders end the watch', async () => {
    const { seen, watch, changesDuring } = await watching(MAIN, 14);
    try {
      expect(seen.stopped).toEqual([]);
      await changesDuring(() => {
        for (let i = 0; i < 20; i++) mkdirSync(resolve(MAIN, `many-${i}`));
      });
      expect(seen.stopped).toHaveLength(1);
      expect(nativeCheckoutFilesMonitorCount()).toBe(0);
    } finally {
      watch.close();
    }
  }, 20_000);

  test('close() stops the watch and its reports', async () => {
    const { watch, changesDuring } = await watching(WT);
    expect(nativeCheckoutFilesMonitorCount()).toBe(1);
    watch.close();
    watch.close();
    expect(await changesDuring(() => writeFileSync(resolve(WT, 'src/deep/a.txt'), 'c'))).toBe(0);
    expect(nativeCheckoutFilesMonitorCount()).toBe(0);
  }, 20_000);
});
