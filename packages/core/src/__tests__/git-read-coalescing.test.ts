// Read-side caching / coalescing for the status and diff-summary scans. Pins
// the CLI path so the tests behave the same with or without the native module.
process.env.FUNNY_DISABLE_NATIVE_GIT = '1';

import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import type { Result } from 'neverthrow';

import { getDiffSummary, getStatusSummary, invalidateCheckout } from '../git/index.js';
import { executeSync, getGitWriteGeneration, gitWrite } from '../git/process.js';

// Each test builds a real repository with dozens of git processes, which a
// loaded Windows (the suites run four at a time) slows well past 20 s.
setDefaultTimeout(120_000);

const TMP_ROOT = resolve(tmpdir(), 'core-git-read-coalescing-' + Date.now());
let tests = 0;
/** This test's directory: one each, since a previous one may not be removable yet. */
let TMP = TMP_ROOT;

function run(cwd: string, args: string[]): string {
  return executeSync('git', args, { cwd }).stdout.trim();
}

function initRepo(name = 'repo'): string {
  const repoPath = resolve(TMP, name);
  mkdirSync(repoPath, { recursive: true });
  run(repoPath, ['init', '-b', 'master']);
  run(repoPath, ['config', 'user.email', 'test@test.com']);
  run(repoPath, ['config', 'user.name', 'Test']);
  writeFileSync(resolve(repoPath, 'base.txt'), 'a\n');
  run(repoPath, ['add', '-A']);
  run(repoPath, ['commit', '-m', 'init']);
  return repoPath;
}

async function unwrap<T, E>(result: PromiseLike<Result<T, E>>): Promise<T> {
  const r = await result;
  if (r.isErr()) throw new Error(String(r.error));
  return r.value;
}

describe('git read coalescing', () => {
  let repo: string;
  beforeEach(() => {
    TMP = resolve(TMP_ROOT, String(++tests));
    mkdirSync(TMP, { recursive: true });
    invalidateCheckout();
    repo = initRepo();
  });
  afterEach(() => {
    invalidateCheckout();
    // A status read past the cache's fresh window (a loaded machine) starts a
    // background `git status`; invalidating stops waiting for it but not the
    // process, which on Windows keeps the directory busy (EBUSY) for a while.
    // The next test uses its own directory, so a leftover one does no harm.
    try {
      rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      // Left in the OS temporary directory.
    }
  });

  test('gitWrite bumps the write generation', async () => {
    const before = getGitWriteGeneration();
    await gitWrite(['status'], { cwd: repo });
    expect(getGitWriteGeneration()).toBeGreaterThan(before);
  });

  test('status cache is not served after a git write', async () => {
    writeFileSync(resolve(repo, 'new.txt'), 'x\n');
    const dirty = await unwrap(getStatusSummary(repo));
    expect(dirty.dirtyFileCount).toBe(1);

    // Still inside the 1s TTL: without the write-generation guard the cached
    // dirty count would be returned here.
    await gitWrite(['add', '-A'], { cwd: repo });
    await gitWrite(['commit', '-m', 'add new'], { cwd: repo });
    const clean = await unwrap(getStatusSummary(repo));
    expect(clean.dirtyFileCount).toBe(0);
  });

  test('a git write in another worktree does not invalidate this status cache', async () => {
    const other = initRepo('other');
    writeFileSync(resolve(repo, 'one.txt'), 'x\n');
    const first = await unwrap(getStatusSummary(repo));
    expect(first.dirtyFileCount).toBe(1);

    // Another agent commits in its own worktree, and the runner fetches.
    writeFileSync(resolve(other, 'theirs.txt'), 'x\n');
    await gitWrite(['add', '-A'], { cwd: other });
    await gitWrite(['commit', '-m', 'theirs'], { cwd: other });
    writeFileSync(resolve(repo, 'two.txt'), 'x\n');

    // Still inside the 1s TTL, so the cached summary is served instead of
    // waiting for a new scan (which would count both files).
    const second = await unwrap(getStatusSummary(repo));
    expect(second).toEqual(first);
  });

  test('concurrent shared diff summaries reuse one scan', async () => {
    writeFileSync(resolve(repo, 'new.txt'), 'x\n');
    const [a, b] = await Promise.all([
      unwrap(getDiffSummary(repo, { onChanged: () => {} })),
      unwrap(getDiffSummary(repo, { onChanged: () => {} })),
    ]);
    expect(a.files[0]).toBe(b.files[0]);
    expect(a.files.map((f) => f.path)).toEqual(['new.txt']);
  });

  test('unshared diff summaries always run their own scan', async () => {
    const [a, b] = await Promise.all([
      unwrap(getDiffSummary(repo, { onChanged: () => {} })),
      unwrap(getDiffSummary(repo)),
    ]);
    expect(a).not.toBe(b);
  });

  test('a diff summary requested after a git write does not join an older scan', async () => {
    writeFileSync(resolve(repo, 'new.txt'), 'x\n');
    const older = getDiffSummary(repo, { onChanged: () => {} });
    await gitWrite(['add', 'new.txt'], { cwd: repo });
    const newer = await unwrap(getDiffSummary(repo, { onChanged: () => {} }));
    await older;
    expect(newer.files).toEqual([expect.objectContaining({ path: 'new.txt', staged: true })]);
  });
});
