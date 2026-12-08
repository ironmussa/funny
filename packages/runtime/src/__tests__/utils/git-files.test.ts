import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
/**
 * Regression tests for the file-picker pipeline.
 *
 * Two things must keep working forever:
 *
 *   1. Heavy build/cache directories are pruned. Letting `Library/`,
 *      `node_modules/`, etc. through balloons the response and crashes the
 *      WS-tunnel ack (incident: CT-12-24, May 2026).
 *   2. The native (`gitoxide`) and CLI (`git ls-files`) backends must agree
 *      on the file set, including the heavy-dir filter — they're hot-swapped
 *      via `getNativeGit()` and we don't want behaviour to drift.
 */
import { execSync } from 'child_process';
import { mkdirSync, writeFileSync, rmSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { getNativeGit } from '@funny/core/git';

import {
  HEAVY_IGNORED_DIRS,
  MAX_GIT_FILES_CACHE_ENTRIES,
  gitFilesCacheSize,
  gitLsFiles,
  invalidateGitFilesCache,
  resolveGitFiles,
  resolveGitFilesIndexed,
} from '../../utils/git-files.js';

function initRepo(dir: string) {
  execSync('git init -q', { cwd: dir });
  execSync('git config user.email test@example.com', { cwd: dir });
  execSync('git config user.name test', { cwd: dir });
}

function commitAll(dir: string) {
  execSync('git add -A && git commit -q -m "init" --allow-empty', { cwd: dir });
}

describe('git-files: heavy-dir filtering', () => {
  let repo: string;

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'git-files-test-'));
    initRepo(repo);
    invalidateGitFilesCache();
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  test('HEAVY_IGNORED_DIRS includes the directories that broke us', () => {
    // Lock in coverage for cache dirs we've actually been bitten by. Adding
    // here is fine; deleting any of these means a regression.
    for (const must of [
      'node_modules',
      '.git',
      'dist',
      'build',
      'Library', // Unity — CT-12-24 incident
      'target', // Rust
      'obj', // .NET
      '__pycache__', // Python
      'vendor',
    ]) {
      expect(HEAVY_IGNORED_DIRS.has(must)).toBe(true);
    }
  });

  test('CLI fallback skips heavy directories at any depth', async () => {
    // tracked file we want to keep
    writeFileSync(join(repo, 'src.ts'), 'export {};');
    // ignored .env at root — should be surfaced
    writeFileSync(join(repo, '.gitignore'), 'node_modules\nLibrary\n.env\n');
    writeFileSync(join(repo, '.env'), 'SECRET=1');
    // heavy dir contents — must be hidden
    mkdirSync(join(repo, 'node_modules', 'foo'), { recursive: true });
    writeFileSync(join(repo, 'node_modules', 'foo', 'index.js'), 'noop');
    mkdirSync(join(repo, 'Library', 'PackageCache'), { recursive: true });
    writeFileSync(join(repo, 'Library', 'PackageCache', 'a.bin'), 'noop');
    // nested heavy dir
    mkdirSync(join(repo, 'packages', 'foo', 'dist'), { recursive: true });
    writeFileSync(join(repo, 'packages', 'foo', 'dist', 'bundle.js'), 'noop');
    writeFileSync(join(repo, 'packages', 'foo', 'src.ts'), 'export {};');
    commitAll(repo);

    const files = await gitLsFiles(repo);

    expect(files).toContain('src.ts');
    expect(files).toContain('.env');
    expect(files).toContain('packages/foo/src.ts');
    expect(files.find((f) => f.startsWith('node_modules/'))).toBeUndefined();
    expect(files.find((f) => f.startsWith('Library/'))).toBeUndefined();
    expect(files.find((f) => f.startsWith('packages/foo/dist/'))).toBeUndefined();
  });

  test('native and CLI backends return the same file set', async () => {
    const native = getNativeGit();
    if (!native?.listFiles) {
      // Native binary not built for this platform — skip rather than fail CI.
      return;
    }

    writeFileSync(join(repo, 'a.ts'), '');
    writeFileSync(join(repo, '.gitignore'), 'node_modules\nLibrary\n.env\n');
    writeFileSync(join(repo, '.env'), 'X=1');
    mkdirSync(join(repo, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(repo, 'node_modules', 'pkg', 'idx.js'), '');
    mkdirSync(join(repo, 'Library', 'cache'), { recursive: true });
    writeFileSync(join(repo, 'Library', 'cache', 'x.bin'), '');
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'src', 'b.ts'), '');
    commitAll(repo);

    const cliSet = new Set(await gitLsFiles(repo));
    const nativeSet = new Set(await native.listFiles(repo, { includeIgnored: true }));

    // Same file set (heavy-dir filter applied identically on both sides).
    expect([...nativeSet].sort()).toEqual([...cliSet].sort());
  });

  /**
   * A caller that truncates the list (the Files dock keeps the first 10 000)
   * must never lose a new file to an ignored virtualenv that sorts before it:
   * ignored files come after every tracked and untracked one.
   */
  function seedIgnoredBeforeUntracked() {
    writeFileSync(join(repo, '.gitignore'), '.venv-speech/\n');
    writeFileSync(join(repo, 'tracked.ts'), '');
    commitAll(repo);
    mkdirSync(join(repo, '.venv-speech', 'lib'), { recursive: true });
    for (let i = 0; i < 5; i++) {
      writeFileSync(join(repo, '.venv-speech', 'lib', `m${i}.py`), '');
    }
    mkdirSync(join(repo, 'docs'), { recursive: true });
    writeFileSync(join(repo, 'docs', 'new.pdf'), '');
  }

  function expectIgnoredLast(files: string[]) {
    const firstIgnored = files.findIndex((f) => f.startsWith('.venv-speech/'));
    expect(firstIgnored).toBeGreaterThan(-1);
    expect(files.indexOf('tracked.ts')).toBeLessThan(firstIgnored);
    expect(files.indexOf('docs/new.pdf')).toBeGreaterThan(-1);
    expect(files.indexOf('docs/new.pdf')).toBeLessThan(firstIgnored);
  }

  test('CLI backend lists ignored files after untracked ones', async () => {
    seedIgnoredBeforeUntracked();
    expectIgnoredLast(await gitLsFiles(repo));
  });

  test('native backend lists ignored files after untracked ones', async () => {
    const native = getNativeGit();
    if (!native?.listFiles) return; // Native binary not built for this platform.
    seedIgnoredBeforeUntracked();
    expectIgnoredLast(await native.listFiles(repo, { includeIgnored: true }));
  });

  test('resolveGitFiles caches and dedupes', async () => {
    writeFileSync(join(repo, 'one.ts'), '');
    writeFileSync(join(repo, 'two.ts'), '');
    commitAll(repo);

    const a = await resolveGitFiles(repo);
    const b = await resolveGitFiles(repo);
    // Cache returns the SAME array reference on hit, not a copy.
    expect(b).toBe(a);
    expect(a).toContain('one.ts');
    expect(a).toContain('two.ts');
  });

  test('resolveGitFilesIndexed answers from an old listing and relists in the background', async () => {
    // Regression: every search more than 5 s after the last one waited for a
    // walk of the whole repository (seconds with a large ignored directory).
    writeFileSync(join(repo, 'one.ts'), '');
    commitAll(repo);
    const first = await resolveGitFilesIndexed(repo);

    writeFileSync(join(repo, 'later.ts'), '');
    const stale = await resolveGitFilesIndexed(repo, { now: Date.now() + 60_000 });
    // The stored list, at once: the new file is not in it yet.
    expect(stale).toBe(first);

    // The background listing replaces it without anyone asking to refresh.
    const deadline = Date.now() + 10_000;
    let current = stale;
    while (!current.includes('later.ts') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      current = await resolveGitFilesIndexed(repo);
    }
    expect(current).toContain('later.ts');
  });

  test('resolveGitFilesIndexed lists again when asked to refresh', async () => {
    writeFileSync(join(repo, 'one.ts'), '');
    commitAll(repo);
    await resolveGitFilesIndexed(repo);

    writeFileSync(join(repo, 'later.ts'), '');
    expect(await resolveGitFilesIndexed(repo)).not.toContain('later.ts');
    expect(await resolveGitFilesIndexed(repo, { refresh: true })).toContain('later.ts');
  });

  test('resolveGitFilesIndexed does not answer from a listing that is too old', async () => {
    writeFileSync(join(repo, 'one.ts'), '');
    commitAll(repo);
    await resolveGitFilesIndexed(repo);

    writeFileSync(join(repo, 'later.ts'), '');
    const tooOld = Date.now() + 60 * 60_000;
    expect(await resolveGitFilesIndexed(repo, { now: tooOld })).toContain('later.ts');
  });
});

describe('git-files: listing cache is bounded', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    invalidateGitFilesCache();
  });

  test('keeps at most MAX_GIT_FILES_CACHE_ENTRIES listings', async () => {
    invalidateGitFilesCache();
    for (let i = 0; i < MAX_GIT_FILES_CACHE_ENTRIES + 4; i++) {
      const dir = mkdtempSync(join(tmpdir(), 'git-files-lru-'));
      dirs.push(dir);
      await resolveGitFiles(dir);
    }
    expect(gitFilesCacheSize()).toBe(MAX_GIT_FILES_CACHE_ENTRIES);
  });

  test('invalidating a directory drops its listing', async () => {
    invalidateGitFilesCache();
    const dir = mkdtempSync(join(tmpdir(), 'git-files-lru-'));
    dirs.push(dir);
    await resolveGitFiles(dir);
    expect(gitFilesCacheSize()).toBe(1);
    invalidateGitFilesCache(dir);
    expect(gitFilesCacheSize()).toBe(0);
  });
});
