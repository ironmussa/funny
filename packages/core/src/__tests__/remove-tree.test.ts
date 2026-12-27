import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { rename, rmdir, unlink } from 'fs/promises';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

import { removeTree } from '../git/remove-tree.js';

describe('removeTree', () => {
  let tmp: string;
  let root: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'remove-tree-'));
    root = join(tmp, 'root');
    mkdirSync(join(root, 'a', 'b'), { recursive: true });
    writeFileSync(join(root, 'a', 'b', 'held.node'), 'x');
    writeFileSync(join(root, 'a', 'free.txt'), 'x');
  });

  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  test('removes a nested folder, and a missing one is a success', async () => {
    expect((await removeTree(root)).isOk()).toBe(true);
    expect(existsSync(root)).toBe(false);
    expect((await removeTree(root)).isOk()).toBe(true);
  });

  test('removes a symbolic link, never what it points to', async () => {
    const outside = join(tmp, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'keep.txt'), 'x');
    symlinkSync(outside, join(root, 'link'), 'junction');
    expect((await removeTree(root)).isOk()).toBe(true);
    expect(existsSync(join(outside, 'keep.txt'))).toBe(true);
  });

  // An NTFS disk through FUSE renames an open file instead of deleting it. A
  // removal that lists the folder again until it is empty never ends there.
  test('ends with an error when a deleted file comes back under another name', async () => {
    let hidden = 0;
    const result = await removeTree(root, {
      unlink: async (path) => {
        if (!path.includes('held') && !path.includes('.fuse_hidden')) return unlink(path);
        await rename(path, join(dirname(path), `.fuse_hidden${hidden++}`));
      },
      rmdir,
    });
    expect(result._unsafeUnwrapErr().message).toContain(join(root, 'a', 'b'));
    expect(hidden).toBe(1);
    expect(existsSync(join(root, 'a', 'free.txt'))).toBe(false);
  });
});
