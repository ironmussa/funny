/**
 * The `[SPARSE CHECKOUT]` block (openspec worktree-sparse-checkout): the
 * excluded paths are read from the checkout's own sparse-checkout list,
 * checked again, and capped.
 */
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { executeSync } from '@funny/core/git';

import {
  excludedPathsOfSparseList,
  readSparseExcludedPaths,
  SPARSE_BLOCK_MAX_PATHS,
  sparseCheckoutPromptBlock,
} from '../../services/agent-startup/sparse-checkout.js';

describe('excludedPathsOfSparseList', () => {
  test('keeps the exclusions and drops what the validator refuses', () => {
    expect(
      excludedPathsOfSparseList([
        '/*',
        '!/production/qa/',
        '!/design/art/',
        '!/../outside',
        '!/-rf',
        '/src/',
        '',
      ]),
    ).toEqual(['production/qa/', 'design/art/']);
  });
});

describe('sparseCheckoutPromptBlock', () => {
  test('no path gives no block', () => {
    expect(sparseCheckoutPromptBlock([])).toBeUndefined();
  });

  test(`lists at most ${SPARSE_BLOCK_MAX_PATHS} paths`, () => {
    const paths = Array.from({ length: SPARSE_BLOCK_MAX_PATHS + 5 }, (_, i) => `p${i}/`);
    const block = sparseCheckoutPromptBlock(paths)!;
    expect(block).toContain(`- p${SPARSE_BLOCK_MAX_PATHS - 1}/`);
    expect(block).not.toContain(`- p${SPARSE_BLOCK_MAX_PATHS}/`);
    expect(block).toContain('…and 5 more');
  });
});

describe('readSparseExcludedPaths', () => {
  test('reads a sparse worktree and finds nothing in a full checkout', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sparse-block-'));
    try {
      const repo = join(dir, 'repo');
      mkdirSync(join(repo, 'big'), { recursive: true });
      const git = (cwd: string, args: string[]) => executeSync('git', args, { cwd });
      git(repo, ['init', '-q']);
      git(repo, ['config', 'user.email', 't@t']);
      git(repo, ['config', 'user.name', 't']);
      writeFileSync(join(repo, 'big/a'), 'a');
      writeFileSync(join(repo, 'README.md'), 'r');
      git(repo, ['add', '.']);
      git(repo, ['commit', '-qm', 'init']);
      const wt = join(dir, 'wt');
      git(repo, ['worktree', 'add', '-q', '--no-checkout', '-b', 'feat', wt]);
      Bun.spawnSync(['git', 'sparse-checkout', 'set', '--no-cone', '--stdin'], {
        cwd: wt,
        stdin: new Blob(['/*\n!/big/\n']),
      });

      expect(await readSparseExcludedPaths(wt)).toEqual(['big/']);
      expect(await readSparseExcludedPaths(repo)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
