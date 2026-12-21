/**
 * Sparse worktrees (openspec worktree-sparse-checkout): `createWorktree` with
 * `sparseExclude` leaves the excluded paths off disk, keeps them in commits and
 * the index, leaves the main checkout full, and rolls back when the sparse step
 * fails.
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import { sparseExcludePatterns } from '@funny/shared/funny-config-schema';

import { getBranchUncommittedStats } from '../git/branch-uncommitted-stats.js';
import { getDiff, getDiffSummary } from '../git/diff.js';
import { getNativeGit } from '../git/native.js';
import { executeSync } from '../git/process.js';
import { getStatusSummary } from '../git/status.js';
import { createWorktree, getWorktreeBasePath } from '../git/worktree.js';

setDefaultTimeout(120_000);

const TMP = resolve(tmpdir(), 'core-worktree-sparse-test-' + Date.now());
let testCount = 0;

afterAll(() => rmSync(TMP, { recursive: true, force: true }));

function git(cwd: string, args: string[]) {
  return executeSync('git', args, { cwd, reject: false });
}

function initRepo(): string {
  const repoPath = resolve(TMP, `test-${++testCount}`, 'project');
  mkdirSync(resolve(repoPath, 'big/nested'), { recursive: true });
  mkdirSync(resolve(repoPath, 'src'), { recursive: true });
  for (const args of [
    ['init'],
    ['config', 'user.email', 'test@test.com'],
    ['config', 'user.name', 'Test'],
    ['config', 'gc.auto', '0'],
    ['config', 'maintenance.auto', 'false'],
  ]) {
    git(repoPath, args);
  }
  writeFileSync(resolve(repoPath, 'README.md'), '# Test');
  writeFileSync(resolve(repoPath, 'big/a.bin'), 'a');
  writeFileSync(resolve(repoPath, 'big/nested/b.bin'), 'b');
  writeFileSync(resolve(repoPath, 'src/index.ts'), 'export {};');
  writeFileSync(resolve(repoPath, 'clip.mp4'), 'video');
  git(repoPath, ['add', '.']);
  git(repoPath, ['commit', '-m', 'initial commit']);
  return repoPath;
}

const sparse = sparseExcludePatterns({ worktree: { exclude: ['big/', '*.mp4', '../x'] } });

describe('sparse worktree creation', () => {
  test('leaves excluded paths off disk with a clean status', async () => {
    const repo = initRepo();
    const steps: string[] = [];
    const result = await createWorktree(
      repo,
      'feat/sparse',
      undefined,
      (step, label, status) => steps.push(`${step}|${label}|${status}`),
      { sparseExclude: sparse },
    );
    expect(result.isOk()).toBe(true);
    const wt = result._unsafeUnwrap();

    expect(existsSync(resolve(wt, 'big'))).toBe(false);
    expect(existsSync(resolve(wt, 'clip.mp4'))).toBe(false);
    expect(existsSync(resolve(wt, 'README.md'))).toBe(true);
    expect(existsSync(resolve(wt, 'src/index.ts'))).toBe(true);
    expect(git(wt, ['status', '--porcelain']).stdout).toBe('');
    expect(git(wt, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim()).toBe('feat/sparse');
    expect(steps).toContain(
      'worktree:sparse|Sparse checkout: 2 paths excluded (ignored: "../x")|completed',
    );
  });

  test('a commit keeps the excluded files and the main checkout stays full', async () => {
    const repo = initRepo();
    const wt = (
      await createWorktree(repo, 'feat/commit', undefined, undefined, { sparseExclude: sparse })
    )._unsafeUnwrap();

    writeFileSync(resolve(wt, 'src/index.ts'), 'export const x = 1;');
    git(wt, ['commit', '-am', 'change']);

    const tree = git(wt, ['ls-tree', '-r', '--name-only', 'HEAD']).stdout.split('\n');
    expect(tree).toEqual(
      expect.arrayContaining(['big/a.bin', 'big/nested/b.bin', 'clip.mp4', 'src/index.ts']),
    );
    expect(git(wt, ['show', 'HEAD:big/a.bin']).stdout).toBe('a');
    expect(git(wt, ['diff', '--stat', 'HEAD~1', 'HEAD']).stdout).toContain('1 file changed');

    expect(git(repo, ['config', '--worktree', '--get', 'core.sparseCheckout']).stdout).toBe('');
    expect(existsSync(resolve(repo, 'big/a.bin'))).toBe(true);
    expect(git(repo, ['status', '--porcelain']).stdout).toBe('');
  });

  test('reuses an existing branch sparsely', async () => {
    const repo = initRepo();
    git(repo, ['branch', 'existing']);
    const wt = (
      await createWorktree(repo, 'existing', undefined, undefined, {
        sparseExclude: sparse,
        reuseExistingBranch: true,
      })
    )._unsafeUnwrap();
    expect(existsSync(resolve(wt, 'big'))).toBe(false);
    expect(existsSync(resolve(wt, 'README.md'))).toBe(true);
    expect(git(wt, ['status', '--porcelain']).stdout).toBe('');
  });

  test('no pattern gives a full checkout', async () => {
    const repo = initRepo();
    const wt = (
      await createWorktree(repo, 'feat/full', undefined, undefined, {
        sparseExclude: sparseExcludePatterns({ worktree: { exclude: ['-rf'] } }),
      })
    )._unsafeUnwrap();
    expect(existsSync(resolve(wt, 'big/a.bin'))).toBe(true);
  });

  test('a failed sparse step leaves no folder, registration or branch', async () => {
    const repo = initRepo();
    // `sparse-checkout set` must write extensions.worktreeConfig to the shared
    // config; a held lock makes it fail. The lock is let go once the step
    // failed, so the rollback can delete the branch.
    const lock = resolve(repo, '.git/config.lock');
    writeFileSync(lock, '');
    const steps: string[] = [];
    const result = await createWorktree(
      repo,
      'feat/broken',
      undefined,
      (step, _label, status) => {
        steps.push(`${step}|${status}`);
        if (step === 'worktree:sparse' && status === 'failed') unlinkSync(lock);
      },
      { sparseExclude: sparse },
    );

    expect(result.isErr()).toBe(true);
    expect(result._unsafeUnwrapErr().message).toContain('Sparse checkout failed');
    expect(steps).toContain('worktree:sparse|failed');
    expect(steps).toContain('worktree:create|failed');
    expect(git(repo, ['worktree', 'list', '--porcelain']).stdout).not.toContain('feat-broken');
    expect(
      git(repo, ['rev-parse', '--verify', '--quiet', 'refs/heads/feat/broken']).exitCode,
    ).not.toBe(0);
    expect(git(repo, ['worktree', 'list']).stdout.split('\n').filter(Boolean)).toHaveLength(1);
    expect(existsSync(resolve(getWorktreeBasePath(repo), 'feat-broken'))).toBe(false);
  });
});

// The status, diff and uncommitted reads go through gitoxide when the native
// module is built; it must honour skip-worktree like git, or every excluded
// file would show as deleted.
describe(`git reads on a sparse worktree (native: ${getNativeGit() ? 'yes' : 'no'})`, () => {
  test('report no change after creation and only the real change after an edit', async () => {
    const repo = initRepo();
    const wt = (
      await createWorktree(repo, 'feat/reads', undefined, undefined, { sparseExclude: sparse })
    )._unsafeUnwrap();

    const status = (await getStatusSummary(wt, 'master', repo))._unsafeUnwrap();
    expect(status.dirtyFileCount).toBe(0);
    expect((await getDiffSummary(wt))._unsafeUnwrap().total).toBe(0);
    expect((await getDiff(wt))._unsafeUnwrap()).toEqual([]);
    expect((await getBranchUncommittedStats(repo, ['feat/reads']))._unsafeUnwrap()).toEqual([]);

    writeFileSync(resolve(wt, 'src/index.ts'), 'export const y = 2;');
    const summary = (await getDiffSummary(wt))._unsafeUnwrap();
    expect(summary.files.map((file) => file.path)).toEqual(['src/index.ts']);
    const stats = (await getBranchUncommittedStats(repo, ['feat/reads']))._unsafeUnwrap();
    expect(stats.map((entry) => entry.branch)).toEqual(['feat/reads']);
  });
});
