// Parity tests: assert the native (gitoxide) path produces the same results
// as the CLI fallback for the same fixture. Toggles FUNNY_DISABLE_NATIVE_GIT
// per call, so unlike git.test.ts / git-integration.test.ts (which pin the
// CLI path at module load), this suite exercises both code paths.
//
// If @funny/native-git isn't built/loadable, the suite is skipped — never
// silently degrades to a CLI-only run that wouldn't catch native regressions.

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { chmodSync, mkdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import {
  getBlame,
  getBranchUncommittedStats,
  getCommitBody,
  getCommitFileDiff,
  getCommitFiles,
  getCommittedBranchSummary,
  getDiff,
  getDiffSummary,
  getFullContextFileDiff,
  getLog,
  getSingleFileDiff,
  getStatusSummary,
  getUnpulledHashes,
  getUnpushedHashes,
  invalidateCheckout,
  stageFiles,
  stashFileDiff,
  stashList,
  stashShow,
} from '../git/index.js';
import {
  cachedNativeRepositoryCount,
  getNativeGit,
  releaseIdleNativeRepositories,
} from '../git/native.js';
import { executeSync, gitRead, gitWrite } from '../git/process.js';

const TMP = resolve(tmpdir(), 'core-git-native-parity-' + Date.now());

function initRepo(name = 'repo'): string {
  const repoPath = resolve(TMP, name);
  mkdirSync(repoPath, { recursive: true });
  executeSync('git', ['init', '-b', 'master'], { cwd: repoPath });
  executeSync('git', ['config', 'user.email', 'test@test.com'], { cwd: repoPath });
  executeSync('git', ['config', 'user.name', 'Test'], { cwd: repoPath });
  return repoPath;
}

function commitAll(repoPath: string, message: string): void {
  executeSync('git', ['add', '-A'], { cwd: repoPath });
  executeSync('git', ['commit', '-m', message], { cwd: repoPath });
}

async function headOf(repoPath: string): Promise<string> {
  return (await gitRead(['rev-parse', 'HEAD'], { cwd: repoPath })).stdout.trim();
}

async function runCli<T>(fn: () => Promise<T>): Promise<T> {
  process.env.FUNNY_DISABLE_NATIVE_GIT = '1';
  try {
    return await fn();
  } finally {
    delete process.env.FUNNY_DISABLE_NATIVE_GIT;
  }
}

async function runNative<T>(fn: () => Promise<T>): Promise<T> {
  delete process.env.FUNNY_DISABLE_NATIVE_GIT;
  return fn();
}

/** Count +/- lines in unified diff output (excluding file headers). */
function countUnifiedDiffLines(diff: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) continue;
    if (line.startsWith('+')) additions++;
    else if (line.startsWith('-')) deletions++;
  }
  return { additions, deletions };
}

async function cliCheckIgnore(cwd: string, paths: string[]): Promise<string[]> {
  if (paths.length === 0) return [];
  const result = await gitRead(['check-ignore', '--stdin'], {
    cwd,
    reject: false,
    stdin: paths.join('\n'),
  });
  if (result.exitCode !== 0 || !result.stdout.trim()) return [];
  return result.stdout
    .trim()
    .split('\n')
    .map((p) => p.trim());
}

async function cliListUnmergedFiles(cwd: string): Promise<string[]> {
  const result = await gitRead(['ls-files', '--unmerged'], { cwd, reject: false });
  if (result.exitCode !== 0 || !result.stdout.trim()) return [];
  const paths = result.stdout
    .trim()
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => l.split('\t').pop() ?? '')
    .filter(Boolean);
  return [...new Set(paths)].sort();
}

async function nativeCheckIgnore(cwd: string, paths: string[]): Promise<string[]> {
  delete process.env.FUNNY_DISABLE_NATIVE_GIT;
  const native = getNativeGit();
  if (!native) throw new Error('native module unavailable');
  return native.checkIgnore(cwd, paths);
}

async function nativeListUnmergedFiles(cwd: string): Promise<string[]> {
  delete process.env.FUNNY_DISABLE_NATIVE_GIT;
  const native = getNativeGit();
  if (!native) throw new Error('native module unavailable');
  return (await native.listUnmergedFiles(cwd)).slice().sort();
}

function initMergeConflict(repo: string): void {
  writeFileSync(resolve(repo, 'conflict.txt'), 'base\n');
  commitAll(repo, 'base');
  executeSync('git', ['checkout', '-b', 'feature'], { cwd: repo });
  writeFileSync(resolve(repo, 'conflict.txt'), 'base\nfeature\n');
  commitAll(repo, 'feature commit');
  executeSync('git', ['checkout', 'master'], { cwd: repo });
  writeFileSync(resolve(repo, 'conflict.txt'), 'base\nmaster\n');
  commitAll(repo, 'master commit');
  executeSync('git', ['merge', 'feature'], { cwd: repo, reject: false });
}

/** Keep in sync with HEAVY_DIRS in packages/native-git/src/list_files.rs */
const HEAVY_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  '.next',
  '.turbo',
  '.cache',
  'coverage',
  '.vite',
  '.parcel-cache',
  '.git',
  'Library',
  'Temp',
  'Logs',
  'target',
  'bin',
  'obj',
  '.gradle',
  '__pycache__',
  '.venv',
  'venv',
  'vendor',
]);

function isUnderHeavyDir(path: string): boolean {
  return path.split('/').some((seg) => HEAVY_DIRS.has(seg));
}

async function cliListFiles(cwd: string): Promise<string[]> {
  const [tracked, ignored] = await Promise.all([
    gitRead(['ls-files', '--cached', '--others', '--exclude-standard'], {
      cwd,
      reject: false,
    }),
    gitRead(['ls-files', '--others', '--ignored', '--exclude-standard'], {
      cwd,
      reject: false,
    }),
  ]);

  const out = new Set<string>();
  if (tracked.exitCode === 0) {
    for (const line of tracked.stdout.split('\n')) {
      const f = line.trim();
      if (f && !isUnderHeavyDir(f)) out.add(f);
    }
  }
  if (ignored.exitCode === 0) {
    for (const line of ignored.stdout.split('\n')) {
      const f = line.trim();
      if (f && !isUnderHeavyDir(f)) out.add(f);
    }
  }
  return [...out].sort();
}

async function nativeListFiles(cwd: string): Promise<string[]> {
  delete process.env.FUNNY_DISABLE_NATIVE_GIT;
  const native = getNativeGit();
  if (!native) throw new Error('native module unavailable');
  return (await native.listFiles(cwd, { includeIgnored: true })).slice().sort();
}

// Load native at module load (before any env-var toggling) so getNativeGit()'s
// require runs with FUNNY_DISABLE_NATIVE_GIT unset. Subsequent calls re-check
// the env on every invocation and respect the toggle. Done synchronously so
// `describe.skipIf` sees the resolved value at registration time.
delete process.env.FUNNY_DISABLE_NATIVE_GIT;
const nativeAvailable = getNativeGit() !== null;
if (!nativeAvailable) {
  // eslint-disable-next-line no-console
  console.warn('[parity] @funny/native-git unavailable — skipping suite');
}

describe.skipIf(!nativeAvailable)('native vs CLI parity', () => {
  beforeEach(() => {
    mkdirSync(TMP, { recursive: true });
  });

  afterEach(() => {
    rmSync(TMP, { recursive: true, force: true });
    delete process.env.FUNNY_DISABLE_NATIVE_GIT;
  });

  // ─── getDiffSummary ──────────────────────────────────────────

  test('getDiffSummary: modified, untracked, deleted, staged-modified, staged-added', async () => {
    const repo = initRepo();
    // Initial: 3 tracked files
    writeFileSync(resolve(repo, 'mod.txt'), 'a\nb\nc\nd\ne\n');
    writeFileSync(resolve(repo, 'del.txt'), 'will be deleted\n');
    writeFileSync(resolve(repo, 'staged-mod.txt'), '1\n2\n3\n4\n');
    commitAll(repo, 'initial');

    // Mutate: modify worktree, delete one file, stage a modification, add untracked, stage new file
    writeFileSync(resolve(repo, 'mod.txt'), 'a\nb\nc\nd\ne\nf\ng\n'); // +2 unstaged
    unlinkSync(resolve(repo, 'del.txt'));
    writeFileSync(resolve(repo, 'staged-mod.txt'), '1\n2\n3\n4\n5\n'); // +1
    executeSync('git', ['add', 'staged-mod.txt'], { cwd: repo });
    writeFileSync(resolve(repo, 'untracked.txt'), 'u1\nu2\nu3\n');
    writeFileSync(resolve(repo, 'staged-new.txt'), 's1\ns2\n');
    executeSync('git', ['add', 'staged-new.txt'], { cwd: repo });

    const cli = await runCli(() => getDiffSummary(repo));
    const native = await runNative(() => getDiffSummary(repo));

    expect(cli.isOk()).toBe(true);
    expect(native.isOk()).toBe(true);
    if (!cli.isOk() || !native.isOk()) return;

    // Same total file count
    expect(native.value.total).toBe(cli.value.total);

    // Build path-keyed maps and compare entry by entry
    const byPath = (xs: typeof cli.value.files) =>
      Object.fromEntries(xs.map((f) => [`${f.path}|${f.staged}`, f]));
    const cliMap = byPath(cli.value.files);
    const natMap = byPath(native.value.files);

    expect(Object.keys(natMap).sort()).toEqual(Object.keys(cliMap).sort());

    for (const key of Object.keys(cliMap)) {
      const c = cliMap[key];
      const n = natMap[key];
      expect(n.path).toBe(c.path);
      expect(n.staged).toBe(c.staged);
      expect(n.status).toBe(c.status);
      expect(n.additions ?? 0).toBe(c.additions ?? 0);
      expect(n.deletions ?? 0).toBe(c.deletions ?? 0);
    }
  });

  test('getDiffSummary: staged deletion and staged+unstaged changes on one file', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'both.txt'), 'x\n');
    writeFileSync(resolve(repo, 'gone.txt'), 'g1\ng2\n');
    mkdirSync(resolve(repo, 'dir'), { recursive: true });
    writeFileSync(resolve(repo, 'dir', 'nested-gone.txt'), 'n\n');
    commitAll(repo, 'initial');

    // MM: stage one change, then change the worktree again.
    writeFileSync(resolve(repo, 'both.txt'), 'x\ny\n');
    executeSync('git', ['add', 'both.txt'], { cwd: repo });
    writeFileSync(resolve(repo, 'both.txt'), 'x\ny\nz\n');
    // D in the index (no longer an index entry, so not in the worktree status either).
    executeSync('git', ['rm', '-q', 'gone.txt', 'dir/nested-gone.txt'], { cwd: repo });

    const cli = await runCli(() => getDiffSummary(repo));
    const native = await runNative(() => getDiffSummary(repo));
    if (!cli.isOk() || !native.isOk()) throw new Error('getDiffSummary failed');

    const rows = (xs: typeof cli.value.files) =>
      xs.map((f) => `${f.staged ? 'S' : 'U'} ${f.status} ${f.path} +${f.additions}-${f.deletions}`);
    expect(rows(cli.value.files).sort()).toEqual([
      'S deleted dir/nested-gone.txt +0-1',
      'S deleted gone.txt +0-2',
      'S modified both.txt +1-0',
    ]);
    // Same entries in the same order (staged first), so `maxFiles` truncates alike.
    expect(rows(native.value.files)).toEqual(rows(cli.value.files));
    expect(native.value.total).toBe(cli.value.total);
  });

  test('staged changes beside folders the index knows as equal to HEAD', async () => {
    const repo = initRepo('head-index');
    // `a-b` sorts between `a/` and `a.txt` differently in a tree and in the index.
    for (const dir of ['a', 'a-b', 'a/deep', 'same']) {
      mkdirSync(resolve(repo, dir), { recursive: true });
      writeFileSync(resolve(repo, dir, 'one.txt'), `${dir}\n`);
      writeFileSync(resolve(repo, dir, 'two.txt'), `${dir}\n`);
    }
    writeFileSync(resolve(repo, 'a.txt'), 'root\n');
    commitAll(repo, 'init');

    const git = (...args: string[]) => executeSync('git', args, { cwd: repo });
    const scan = async () => {
      invalidateCheckout(repo);
      const diff = (await getDiffSummary(repo))._unsafeUnwrap();
      const status = (await getStatusSummary(repo))._unsafeUnwrap();
      return {
        diff: diff.files.map(
          (f) => `${f.staged ? 'S' : 'U'} ${f.status} ${f.path} +${f.additions}-${f.deletions}`,
        ),
        dirty: status.dirtyFileCount,
        lines: [status.linesAdded, status.linesDeleted],
      };
    };

    // Nothing staged: no folder differs.
    expect((await runNative(scan)).diff).toEqual([]);

    writeFileSync(resolve(repo, 'a/deep/one.txt'), 'changed\n');
    writeFileSync(resolve(repo, 'a-b/new.txt'), 'new\n');
    git('add', '-A');
    const staged = ['S added a-b/new.txt +1-0', 'S modified a/deep/one.txt +1-1'];
    expect(await runNative(scan)).toEqual({ diff: staged, dirty: 2, lines: [2, 1] });
    expect((await runCli(scan)).diff).toEqual(staged);

    // `write-tree` makes every folder's record valid again, with its new id.
    git('write-tree');
    expect((await runNative(scan)).diff).toEqual(staged);

    git('rm', '-q', '-r', 'same');
    const withDeletions = [...staged, 'S deleted same/one.txt +0-1', 'S deleted same/two.txt +0-1'];
    expect((await runNative(scan)).diff).toEqual(withDeletions);
    expect((await runCli(scan)).diff).toEqual(withDeletions);
  });

  test('getDiffSummary: a staged rename shows as delete + add on both paths', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'old.txt'), 'r1\nr2\nr3\nr4\n');
    commitAll(repo, 'initial');
    executeSync('git', ['mv', 'old.txt', 'new.txt'], { cwd: repo });

    const cli = await runCli(() => getDiffSummary(repo));
    const native = await runNative(() => getDiffSummary(repo));
    if (!cli.isOk() || !native.isOk()) throw new Error('getDiffSummary failed');

    const rows = (xs: typeof cli.value.files) =>
      xs.map((f) => `${f.staged ? 'S' : 'U'} ${f.status} ${f.path} +${f.additions}-${f.deletions}`);
    expect(rows(cli.value.files)).toEqual(['S added new.txt +4-0', 'S deleted old.txt +0-4']);
    expect(rows(native.value.files)).toEqual(rows(cli.value.files));
  });

  test('getDiff (CLI): a staged rename lists both files with their diffs', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'old.txt'), 'r1\nr2\n');
    commitAll(repo, 'initial');
    executeSync('git', ['mv', 'old.txt', 'new.txt'], { cwd: repo });

    const result = await runCli(() => getDiff(repo));
    if (!result.isOk()) throw new Error('getDiff failed');
    const files = result.value.map((d) => ({
      key: `${d.staged ? 'S' : 'U'} ${d.status} ${d.path}`,
      diff: d.diff,
    }));
    expect(files.map((f) => f.key)).toEqual(['S added new.txt', 'S deleted old.txt']);
    expect(files[0].diff).toContain('+r1');
    expect(files[1].diff).toContain('-r1');
  });

  test('getDiffSummary: clean repo returns no files', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'a.txt'), 'x\n');
    commitAll(repo, 'init');

    const cli = await runCli(() => getDiffSummary(repo));
    const native = await runNative(() => getDiffSummary(repo));

    expect(cli.isOk() && native.isOk()).toBe(true);
    if (cli.isOk() && native.isOk()) {
      expect(cli.value.total).toBe(0);
      expect(native.value.total).toBe(0);
    }
  });

  test('getDiffSummary: stageFiles uses native check-ignore (no panic on ignored paths)', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, '.gitignore'), '*.log\nnode_modules/\n');
    writeFileSync(resolve(repo, 'kept.txt'), 'k\n');
    commitAll(repo, 'init');

    writeFileSync(resolve(repo, 'kept.txt'), 'k\nupdated\n');
    writeFileSync(resolve(repo, 'app.log'), 'noise\n'); // ignored
    writeFileSync(resolve(repo, 'kept-also.txt'), 'new\n');

    // Stage a mix; ignored paths must not abort the operation under either path.
    const cli = await runCli(() => stageFiles(repo, ['kept.txt', 'app.log', 'kept-also.txt']));
    expect(cli.isOk()).toBe(true);

    // Reset and try with native
    executeSync('git', ['reset', 'HEAD'], { cwd: repo });
    const native = await runNative(() =>
      stageFiles(repo, ['kept.txt', 'app.log', 'kept-also.txt']),
    );
    expect(native.isOk()).toBe(true);

    // Both runs should leave kept.txt + kept-also.txt staged, app.log ignored.
    const summary = await runCli(() => getDiffSummary(repo));
    if (summary.isOk()) {
      const stagedPaths = summary.value.files
        .filter((f) => f.staged)
        .map((f) => f.path)
        .sort();
      expect(stagedPaths).toEqual(['kept-also.txt', 'kept.txt']);
    }
  });

  // ─── getCommittedBranchSummary ───────────────────────────────

  test('getCommittedBranchSummary: branch ahead of base, not merged', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'a.txt'), '1\n2\n3\n');
    commitAll(repo, 'base');

    executeSync('git', ['checkout', '-b', 'feature'], { cwd: repo });
    writeFileSync(resolve(repo, 'a.txt'), '1\n2\n3\n4\n5\n'); // +2
    writeFileSync(resolve(repo, 'b.txt'), 'new\nfile\nthree\nfour\n'); // +4
    commitAll(repo, 'feature commit');

    const cli = await runCli(() => getCommittedBranchSummary(repo, 'master', 'feature'));
    const native = await runNative(() => getCommittedBranchSummary(repo, 'master', 'feature'));

    expect(cli.isOk() && native.isOk()).toBe(true);
    if (!cli.isOk() || !native.isOk()) return;

    expect(native.value.linesAdded).toBe(cli.value.linesAdded);
    expect(native.value.linesDeleted).toBe(cli.value.linesDeleted);
    expect(native.value.unpushedCommitCount).toBe(cli.value.unpushedCommitCount);
    expect(native.value.unpulledCommitCount).toBe(cli.value.unpulledCommitCount);
    expect(native.value.hasRemoteBranch).toBe(cli.value.hasRemoteBranch);
    expect(native.value.isMergedIntoBase).toBe(cli.value.isMergedIntoBase);

    // Sanity: 6 lines added (2 + 4), not merged
    expect(native.value.linesAdded).toBe(6);
    expect(native.value.isMergedIntoBase).toBe(false);
    expect(native.value.unpushedCommitCount).toBe(1);
  });

  test('getCommittedBranchSummary: binary files count no lines, text files still do', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'a.txt'), '1\n');
    commitAll(repo, 'base');

    executeSync('git', ['checkout', '-b', 'feature'], { cwd: repo });
    writeFileSync(resolve(repo, 'a.txt'), '1\n2\n3\n'); // +2
    // Native skips these by extension without reading them; git sees binary
    // content (a NUL byte) and reports no lines either.
    writeFileSync(resolve(repo, 'sprite.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 10, 2]));
    writeFileSync(resolve(repo, 'theme.ogg'), Buffer.from([0x4f, 0x67, 0, 10, 10, 10]));
    commitAll(repo, 'feature with assets');

    const cli = await runCli(() => getCommittedBranchSummary(repo, 'master', 'feature'));
    const native = await runNative(() => getCommittedBranchSummary(repo, 'master', 'feature'));

    expect(cli.isOk() && native.isOk()).toBe(true);
    if (!cli.isOk() || !native.isOk()) return;
    expect(native.value.linesAdded).toBe(cli.value.linesAdded);
    expect(native.value.linesDeleted).toBe(cli.value.linesDeleted);
    expect(native.value.linesAdded).toBe(2);
  });

  test('getCommittedBranchSummary: a new commit on the branch is counted (line counts are cached per commit pair)', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'a.txt'), '1\n');
    commitAll(repo, 'base');
    executeSync('git', ['checkout', '-b', 'feature'], { cwd: repo });
    writeFileSync(resolve(repo, 'a.txt'), '1\n2\n'); // +1
    commitAll(repo, 'first');

    const first = await runNative(() => getCommittedBranchSummary(repo, 'master', 'feature'));
    const again = await runNative(() => getCommittedBranchSummary(repo, 'master', 'feature'));
    expect(first.isOk() && again.isOk()).toBe(true);
    if (!first.isOk() || !again.isOk()) return;
    expect(first.value.linesAdded).toBe(1);
    expect(again.value).toEqual(first.value);

    writeFileSync(resolve(repo, 'a.txt'), '1\n2\n3\n4\n'); // +2 more
    commitAll(repo, 'second');
    const after = await runNative(() => getCommittedBranchSummary(repo, 'master', 'feature'));
    const cli = await runCli(() => getCommittedBranchSummary(repo, 'master', 'feature'));
    expect(after.isOk() && cli.isOk()).toBe(true);
    if (!after.isOk() || !cli.isOk()) return;
    expect(after.value.linesAdded).toBe(3);
    expect(after.value.linesAdded).toBe(cli.value.linesAdded);
    expect(after.value.unpushedCommitCount).toBe(2);
  });

  test('releaseIdleRepositories drops cached repositories', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'a.txt'), 'x\n');
    commitAll(repo, 'base');
    const native = getNativeGit();
    if (!native) return;

    await native.getLog(repo, 1);
    expect(cachedNativeRepositoryCount()).toBeGreaterThan(0);
    expect(releaseIdleNativeRepositories(0)).toBeGreaterThan(0);
    expect(cachedNativeRepositoryCount()).toBe(0);
    // A released repository opens again on the next call.
    expect((await native.getLog(repo, 1)).length).toBe(1);
  });

  test('getCommittedBranchSummary: fully-merged branch reports isMergedIntoBase=true', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'a.txt'), 'x\n');
    commitAll(repo, 'base');

    executeSync('git', ['checkout', '-b', 'feature'], { cwd: repo });
    writeFileSync(resolve(repo, 'b.txt'), 'y\n');
    commitAll(repo, 'feature');

    executeSync('git', ['checkout', 'master'], { cwd: repo });
    executeSync('git', ['merge', '--no-ff', 'feature', '-m', 'merge feature'], { cwd: repo });

    const cli = await runCli(() => getCommittedBranchSummary(repo, 'master', 'feature'));
    const native = await runNative(() => getCommittedBranchSummary(repo, 'master', 'feature'));

    expect(cli.isOk() && native.isOk()).toBe(true);
    if (!cli.isOk() || !native.isOk()) return;

    expect(native.value.isMergedIntoBase).toBe(true);
    expect(cli.value.isMergedIntoBase).toBe(true);
    // After merge, feature still differs from master (master has the merge commit
    // ahead). Both paths should agree.
    expect(native.value.linesAdded).toBe(cli.value.linesAdded);
    expect(native.value.linesDeleted).toBe(cli.value.linesDeleted);
  });

  test('getCommittedBranchSummary: identical branches report 0 lines, 0 commits ahead', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'a.txt'), 'x\n');
    commitAll(repo, 'base');
    executeSync('git', ['checkout', '-b', 'twin'], { cwd: repo });

    const cli = await runCli(() => getCommittedBranchSummary(repo, 'master', 'twin'));
    const native = await runNative(() => getCommittedBranchSummary(repo, 'master', 'twin'));

    expect(cli.isOk() && native.isOk()).toBe(true);
    if (!cli.isOk() || !native.isOk()) return;

    expect(native.value.linesAdded).toBe(0);
    expect(native.value.linesDeleted).toBe(0);
    expect(native.value.unpushedCommitCount).toBe(0);
    expect(native.value.isMergedIntoBase).toBe(true); // tip(base) == tip(twin)
    expect(cli.value.isMergedIntoBase).toBe(true);
  });

  test('getCommittedBranchSummary: branch with deletions matches CLI', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'a.txt'), '1\n2\n3\n');
    writeFileSync(resolve(repo, 'b.txt'), 'x\ny\n');
    commitAll(repo, 'base');

    executeSync('git', ['checkout', '-b', 'feature'], { cwd: repo });
    writeFileSync(resolve(repo, 'a.txt'), '1\n2\n3\n4\n'); // +1
    unlinkSync(resolve(repo, 'b.txt')); // -2
    commitAll(repo, 'feature with deletion');

    const cli = await runCli(() => getCommittedBranchSummary(repo, 'master', 'feature'));
    const native = await runNative(() => getCommittedBranchSummary(repo, 'master', 'feature'));

    expect(cli.isOk() && native.isOk()).toBe(true);
    if (!cli.isOk() || !native.isOk()) return;

    expect(native.value.linesAdded).toBe(cli.value.linesAdded);
    expect(native.value.linesDeleted).toBe(cli.value.linesDeleted);
    expect(native.value.linesAdded).toBe(1);
    expect(native.value.linesDeleted).toBe(2);
  });

  // ─── getStatusSummary ────────────────────────────────────────

  test('getStatusSummary: dirty count and line stats match CLI', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'tracked.txt'), 'a\nb\nc\n');
    commitAll(repo, 'init');
    writeFileSync(resolve(repo, 'tracked.txt'), 'a\nb\nc\nd\ne\n'); // +2
    writeFileSync(resolve(repo, 'new.txt'), 'x\ny\nz\n'); // +3 untracked

    invalidateCheckout(repo);
    const cli = await runCli(() => getStatusSummary(repo));
    invalidateCheckout(repo);
    const native = await runNative(() => getStatusSummary(repo));

    expect(cli.isOk() && native.isOk()).toBe(true);
    if (!cli.isOk() || !native.isOk()) return;

    expect(native.value.dirtyFileCount).toBe(cli.value.dirtyFileCount);
    expect(native.value.linesAdded).toBe(cli.value.linesAdded);
    expect(native.value.linesDeleted).toBe(cli.value.linesDeleted);
    expect(native.value.dirtyFileCount).toBe(2);
    expect(native.value.linesAdded).toBe(5);
  });

  test('getStatusSummary: counts what is removed from the index and staged mode changes', async () => {
    const repo = initRepo('status-staged-only');
    mkdirSync(resolve(repo, 'dir'));
    writeFileSync(resolve(repo, 'dir/gone.txt'), 'a\nb\nc\n');
    writeFileSync(resolve(repo, 'untracked.txt'), 'a\nb\n');
    writeFileSync(resolve(repo, 'old.txt'), 'a\n');
    writeFileSync(resolve(repo, 'run.sh'), 'a\n');
    writeFileSync(resolve(repo, 'data.bin'), Buffer.from([0, 10, 10]));
    writeFileSync(resolve(repo, 'data.dat'), 'a\n');
    writeFileSync(resolve(repo, '.gitattributes'), '*.dat binary\n');
    commitAll(repo, 'init');

    const git = (...args: string[]) => executeSync('git', args, { cwd: repo });
    const scan = async () => {
      invalidateCheckout(repo);
      const status = (await getStatusSummary(repo))._unsafeUnwrap();
      return [status.dirtyFileCount, status.linesAdded, status.linesDeleted];
    };
    const expectBoth = async (stats: number[]) => {
      expect(await runNative(scan)).toEqual(stats);
      expect(await runCli(scan)).toEqual(stats);
    };

    git('rm', '-q', 'dir/gone.txt');
    await expectBoth([1, 0, 3]);

    git('rm', '-q', 'data.bin', 'data.dat');
    await expectBoth([3, 0, 3]);

    // Still on disk: one file of the list, with the lines of the staged deletion
    // and of the untracked file.
    git('rm', '-q', '--cached', 'untracked.txt');
    await expectBoth([4, 2, 5]);

    git('update-index', '--chmod=+x', 'run.sh');
    // The file on disk follows, so the change is only in the index.
    chmodSync(resolve(repo, 'run.sh'), 0o755);
    await expectBoth([5, 2, 5]);
    const listed = async () =>
      (await getDiffSummary(repo))
        ._unsafeUnwrap()
        .files.filter((f) => f.path === 'run.sh')
        .map((f) => `${f.staged ? 'S' : 'U'} ${f.status} +${f.additions}-${f.deletions}`);
    expect(await runNative(listed)).toEqual(['S modified +0-0']);
    expect(await runCli(listed)).toEqual(['S modified +0-0']);

    // A rename is a deletion and an addition, as the file list shows it.
    git('mv', 'old.txt', 'new.txt');
    await expectBoth([7, 3, 6]);
  });

  test('the status counts what the file list shows', async () => {
    const repo = initRepo('status-is-the-list');
    writeFileSync(resolve(repo, 'both.txt'), 'a\nb\nc\n');
    writeFileSync(resolve(repo, 'big.txt'), 'x\n'.repeat(400_000));
    writeFileSync(resolve(repo, 'generated.lock'), 'a\n');
    writeFileSync(resolve(repo, '.gitattributes'), '*.lock -diff\n');
    commitAll(repo, 'init');

    // More new files than the native status used to read.
    for (let i = 0; i < 250; i++) writeFileSync(resolve(repo, `new-${i}.txt`), '1\n2\n');
    writeFileSync(resolve(repo, 'big.txt'), 'x\n'.repeat(400_000) + 'y\n');
    writeFileSync(resolve(repo, 'generated.lock'), 'a\nb\nc\n');
    writeFileSync(resolve(repo, 'both.txt'), 'a\nb\nc\nstaged\n');
    executeSync('git', ['add', 'both.txt'], { cwd: repo });
    writeFileSync(resolve(repo, 'both.txt'), 'a\nb\nc\nstaged\nafter\n');

    const scan = async () => {
      const list = (await getDiffSummary(repo))._unsafeUnwrap();
      const status = (await getStatusSummary(repo))._unsafeUnwrap();
      const linesOf = (path: string) => {
        const file = list.files.find((f) => f.path === path);
        return [file?.additions, file?.deletions];
      };
      return {
        listed: list.total,
        counted: status.dirtyFileCount,
        lines: [status.linesAdded, status.linesDeleted],
        both: linesOf('both.txt'),
        big: linesOf('big.txt'),
        lock: linesOf('generated.lock'),
      };
    };
    const expected = {
      listed: 253,
      counted: 253,
      // 250 new files, one line of big.txt and both lines of both.txt.
      lines: [503, 0],
      both: [1, 0],
      big: [1, 0],
      lock: [0, 0],
    };
    expect(await runNative(scan)).toEqual(expected);
    invalidateCheckout(repo);
    expect(await runCli(scan)).toEqual(expected);
  });

  test('getStatusSummary: excludes binary untracked files from line counts', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'text.txt'), 'a\n');
    commitAll(repo, 'init');

    writeFileSync(resolve(repo, 'text.txt'), 'a\nb\n');
    writeFileSync(resolve(repo, 'binary.bin'), Buffer.from([0, 1, 2, 0]));

    invalidateCheckout(repo);
    const cli = await runCli(() => getStatusSummary(repo));
    invalidateCheckout(repo);
    const native = await runNative(() => getStatusSummary(repo));

    expect(cli.isOk() && native.isOk()).toBe(true);
    if (!cli.isOk() || !native.isOk()) return;

    expect(native.value.linesAdded).toBe(cli.value.linesAdded);
    expect(native.value.linesDeleted).toBe(cli.value.linesDeleted);
    expect(native.value.linesAdded).toBe(1);
  });

  // ─── getCommitFiles ──────────────────────────────────────────

  test('getCommitFiles: nested folders, a file turned folder and a root commit', async () => {
    const repo = initRepo();
    mkdirSync(resolve(repo, 'same/deep'), { recursive: true });
    mkdirSync(resolve(repo, 'gone/deep'), { recursive: true });
    writeFileSync(resolve(repo, 'same/deep/a.txt'), 'a\n');
    writeFileSync(resolve(repo, 'gone/deep/b.txt'), 'b\nb\n');
    writeFileSync(resolve(repo, 'swap'), 'file\n');
    commitAll(repo, 'root');
    const root = await headOf(repo);
    rmSync(resolve(repo, 'gone'), { recursive: true });
    unlinkSync(resolve(repo, 'swap'));
    mkdirSync(resolve(repo, 'swap/in'), { recursive: true });
    writeFileSync(resolve(repo, 'swap/in/c.txt'), 'one\ntwo\nthree\n');
    commitAll(repo, 'move things');
    const head = await headOf(repo);

    const cli = (await runCli(() => getCommitFiles(repo, head)))._unsafeUnwrap();
    const native = (await runNative(() => getCommitFiles(repo, head)))._unsafeUnwrap();
    const byPath = (a: { path: string }, b: { path: string }) => a.path.localeCompare(b.path);
    expect(native.length).toBe(3);
    expect([...native].sort(byPath)).toEqual([...cli].sort(byPath));

    // The CLI path lists nothing for a root commit; the native one lists its files.
    const first = (await runNative(() => getCommitFiles(repo, root)))._unsafeUnwrap();
    expect(first.map((file) => [file.path, file.status, file.additions])).toEqual([
      ['gone/deep/b.txt', 'added', 2],
      ['same/deep/a.txt', 'added', 1],
      ['swap', 'added', 1],
    ]);
  });

  test('getCommitFiles: a commit large enough for several threads lists every file once', async () => {
    const repo = initRepo('commit-many-files');
    const lines = (n: number) => 'x\n'.repeat(n);
    for (let i = 0; i < 150; i++) writeFileSync(resolve(repo, `f${i}.txt`), lines(i + 1));
    commitAll(repo, 'root');
    for (let i = 0; i < 150; i++) {
      if (i % 3 === 0) unlinkSync(resolve(repo, `f${i}.txt`));
      else writeFileSync(resolve(repo, `f${i}.txt`), `${lines(i + 1)}${'y\n'.repeat(i)}`);
      writeFileSync(resolve(repo, `new${i}.txt`), lines(i + 2));
    }
    commitAll(repo, 'many');
    const head = await headOf(repo);

    const cli = (await runCli(() => getCommitFiles(repo, head)))._unsafeUnwrap();
    // The module itself: `getCommitFiles` would hide its failure behind the CLI.
    const native = await getNativeGit()!.getCommitFiles(repo, head);
    const byPath = (a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : 1);
    expect(native).toHaveLength(300);
    expect(native).toEqual([...cli].sort(byPath));
  });

  test('getCommitFiles: symlinks, modes and submodules match CLI', async () => {
    const repo = initRepo('commit-file-kinds');
    writeFileSync(resolve(repo, 'to-link'), 'one\ntwo\n');
    writeFileSync(resolve(repo, 'script.sh'), 'echo\n');
    symlinkSync('script.sh', resolve(repo, 'link'));
    const setModule = (commit: string) =>
      gitWrite(['update-index', '--add', '--cacheinfo', `160000,${commit},module`], { cwd: repo });
    await gitWrite(['add', '-A'], { cwd: repo });
    await setModule('1'.repeat(40));
    await gitWrite(['commit', '-m', 'first'], { cwd: repo });
    const root = await headOf(repo);

    unlinkSync(resolve(repo, 'to-link'));
    symlinkSync('script.sh', resolve(repo, 'to-link'));
    chmodSync(resolve(repo, 'script.sh'), 0o755);
    unlinkSync(resolve(repo, 'link'));
    symlinkSync('to-link', resolve(repo, 'link'));
    await gitWrite(['add', 'to-link', 'script.sh', 'link'], { cwd: repo });
    await setModule('2'.repeat(40));
    await gitWrite(['commit', '-m', 'second'], { cwd: repo });
    const head = await headOf(repo);

    // The module itself: `getCommitFiles` would hide its failure behind the CLI.
    const native = await getNativeGit()!.getCommitFiles(repo, head);
    const cli = (await runCli(() => getCommitFiles(repo, head)))._unsafeUnwrap();
    expect(native).toEqual(cli);
    expect(native.map((f) => [f.path, f.status, f.additions, f.deletions])).toEqual([
      ['link', 'modified', 1, 1],
      ['module', 'modified', 1, 1],
      ['script.sh', 'modified', 0, 0],
      ['to-link', 'modified', 1, 2],
    ]);
    const first = await getNativeGit()!.getCommitFiles(repo, root);
    expect(first.map((f) => [f.path, f.status, f.additions])).toEqual([
      ['link', 'added', 1],
      ['module', 'added', 1],
      ['script.sh', 'added', 1],
      ['to-link', 'added', 2],
    ]);
  });

  test('getCommitFiles: does not read the index of the checkout', async () => {
    const repo = initRepo('commit-files-bad-index');
    writeFileSync(resolve(repo, 'a.txt'), 'a\n');
    commitAll(repo, 'first');
    const head = await headOf(repo);
    writeFileSync(resolve(repo, '.git/index'), 'not an index');

    const files = await getNativeGit()!.getCommitFiles(repo, head);
    expect(files.map((f) => f.path)).toEqual(['a.txt']);
  });

  test('getCommitFiles: a missing blob is an error, or fetched in a partial clone', async () => {
    const repo = initRepo('commit-files-missing');
    writeFileSync(resolve(repo, 'a.txt'), 'old\n');
    commitAll(repo, 'first');
    writeFileSync(resolve(repo, 'a.txt'), 'new\nlines\n');
    commitAll(repo, 'second');
    writeFileSync(resolve(repo, 'a.txt'), 'last\n');
    commitAll(repo, 'third');
    const second = (await gitRead(['rev-parse', 'HEAD~1'], { cwd: repo })).stdout.trim();
    await gitWrite(['config', 'uploadpack.allowFilter', 'true'], { cwd: repo });
    await gitWrite(['config', 'uploadpack.allowAnySHA1InWant', 'true'], { cwd: repo });
    const partial = resolve(TMP, 'commit-files-partial');
    await gitWrite(['clone', '--filter=blob:none', `file://${repo}`, partial], { cwd: TMP });

    await expect(getNativeGit()!.getCommitFiles(partial, second)).rejects.toThrow(
      'Failed to read blob',
    );
    const fetched = (await runNative(() => getCommitFiles(partial, second)))._unsafeUnwrap();
    expect(fetched).toEqual([{ path: 'a.txt', status: 'modified', additions: 2, deletions: 1 }]);

    const blob = (await gitRead(['rev-parse', 'HEAD~1:a.txt'], { cwd: repo })).stdout.trim();
    rmSync(resolve(repo, '.git/objects', blob.slice(0, 2), blob.slice(2)));
    expect((await runNative(() => getCommitFiles(repo, second))).isErr()).toBe(true);
  });

  test('getCommitFiles, stashShow: the fallback of a partial clone gives the native answer', async () => {
    const repo = initRepo('commit-files-fallback');
    const git = (...args: string[]) => gitWrite(args, { cwd: repo });
    writeFileSync(resolve(repo, 'café.txt'), 'one\n');
    commitAll(repo, 'root');
    await git('checkout', '-q', '-b', 'side');
    writeFileSync(resolve(repo, 'side file.txt'), 'side\n');
    commitAll(repo, 'side');
    await git('checkout', '-q', '-');
    writeFileSync(resolve(repo, 'café.txt'), 'one\ntwo\n');
    commitAll(repo, 'main');
    await git('merge', '-q', '--no-ff', '-m', 'merge', 'side');
    writeFileSync(resolve(repo, 'café.txt'), 'stashed\n');
    await git('stash');
    await git('tag', 'stashed', 'stash@{0}');
    // The newest commit has none of the files: a clone without blobs lacks them all.
    await git('rm', '-q', '-r', '.');
    writeFileSync(resolve(repo, 'end.txt'), 'end\n');
    commitAll(repo, 'end');
    await git('config', 'uploadpack.allowFilter', 'true');
    await git('config', 'uploadpack.allowAnySHA1InWant', 'true');

    const revs = (await gitRead(['rev-parse', 'HEAD~3', 'HEAD~1'], { cwd: repo })).stdout;
    const [root, merge] = revs.trim().split('\n');
    const expected = {
      [root]: [{ path: 'café.txt', status: 'added', additions: 1, deletions: 0 }],
      [merge]: [{ path: 'side file.txt', status: 'added', additions: 1, deletions: 0 }],
    };
    for (const [i, [commit, files]] of Object.entries(expected).entries()) {
      const partial = resolve(TMP, `commit-files-fallback-${i}`);
      await gitWrite(['clone', '-q', '--filter=blob:none', `file://${repo}`, partial], {
        cwd: TMP,
      });
      await expect(getNativeGit()!.getCommitFiles(partial, commit)).rejects.toThrow();
      expect((await runNative(() => getCommitFiles(partial, commit)))._unsafeUnwrap()).toEqual(
        files,
      );
      expect(await getNativeGit()!.getCommitFiles(repo, commit)).toEqual(files);
    }

    const partial = resolve(TMP, 'stash-fallback');
    await gitWrite(['clone', '-q', '--filter=blob:none', `file://${repo}`, partial], { cwd: TMP });
    await gitWrite(['update-ref', '--create-reflog', '-m', 'wip', 'refs/stash', 'stashed'], {
      cwd: partial,
    });
    await expect(getNativeGit()!.getStashShow(partial, 'stash@{0}')).rejects.toThrow();
    const stashed = (await runNative(() => stashShow(partial)))._unsafeUnwrap();
    expect(stashed).toEqual([{ path: 'café.txt', additions: 1, deletions: 2 }]);
    expect(await getNativeGit()!.getStashShow(repo, 'stash@{0}')).toEqual(stashed);
  });

  test('getCommitFiles: an unreadable parent is an error, the edge of a shallow clone is not', async () => {
    const repo = initRepo('commit-files-parent');
    writeFileSync(resolve(repo, 'a.txt'), 'a\n');
    commitAll(repo, 'first');
    writeFileSync(resolve(repo, 'b.txt'), 'b\n');
    commitAll(repo, 'second');
    const head = await headOf(repo);

    const shallow = resolve(TMP, 'commit-files-shallow');
    await gitWrite(['clone', '-q', '--depth=1', `file://${repo}`, shallow], { cwd: TMP });
    const native = await getNativeGit()!.getCommitFiles(shallow, head);
    expect(native.map((f) => [f.path, f.status])).toEqual([
      ['a.txt', 'added'],
      ['b.txt', 'added'],
    ]);
    expect(native).toEqual((await runCli(() => getCommitFiles(shallow, head)))._unsafeUnwrap());

    const tree = (await gitRead(['rev-parse', 'HEAD~1^{tree}'], { cwd: repo })).stdout.trim();
    rmSync(resolve(repo, '.git/objects', tree.slice(0, 2), tree.slice(2)));
    await expect(getNativeGit()!.getCommitFiles(repo, head)).rejects.toThrow('parent tree');
  });

  test('getCommitFiles: added, modified, deleted entries match CLI', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'keep.txt'), 'old\n');
    writeFileSync(resolve(repo, 'gone.txt'), 'bye\n');
    commitAll(repo, 'init');

    writeFileSync(resolve(repo, 'keep.txt'), 'old\nnew\n');
    unlinkSync(resolve(repo, 'gone.txt'));
    writeFileSync(resolve(repo, 'added.txt'), 'added\n');
    commitAll(repo, 'second');

    const hash = executeSync('git', ['rev-parse', 'HEAD'], { cwd: repo }).stdout.trim();

    const cli = await runCli(() => getCommitFiles(repo, hash));
    const native = await runNative(() => getCommitFiles(repo, hash));

    expect(cli.isOk() && native.isOk()).toBe(true);
    if (!cli.isOk() || !native.isOk()) return;

    const byPath = (files: typeof cli.value) => Object.fromEntries(files.map((f) => [f.path, f]));
    const cliMap = byPath(cli.value);
    const natMap = byPath(native.value);

    expect(Object.keys(natMap).sort()).toEqual(Object.keys(cliMap).sort());
    for (const path of Object.keys(cliMap)) {
      expect(natMap[path].status).toBe(cliMap[path].status);
      expect(natMap[path].additions).toBe(cliMap[path].additions);
      expect(natMap[path].deletions).toBe(cliMap[path].deletions);
    }
  });

  // ─── getDiffSummary (edge cases) ─────────────────────────────

  test('getDiffSummary: binary gitattributes yields zero line counts', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, '.gitattributes'), '*.bin binary\n');
    writeFileSync(resolve(repo, 'text.txt'), 'hello\n');
    commitAll(repo, 'init');

    writeFileSync(resolve(repo, 'text.txt'), 'hello\nworld\n');
    writeFileSync(resolve(repo, 'data.bin'), Buffer.from([0, 1, 2, 3, 0]));

    const cli = await runCli(() => getDiffSummary(repo));
    const native = await runNative(() => getDiffSummary(repo));

    expect(cli.isOk() && native.isOk()).toBe(true);
    if (!cli.isOk() || !native.isOk()) return;

    const byPath = (files: typeof cli.value.files) =>
      Object.fromEntries(files.map((f) => [f.path, f]));
    const cliMap = byPath(cli.value.files);
    const natMap = byPath(native.value.files);

    expect(Object.keys(natMap).sort()).toEqual(Object.keys(cliMap).sort());
    for (const path of Object.keys(cliMap)) {
      expect(natMap[path].additions ?? 0).toBe(cliMap[path].additions ?? 0);
      expect(natMap[path].deletions ?? 0).toBe(cliMap[path].deletions ?? 0);
    }

    const binary = natMap['data.bin'];
    expect(binary?.additions ?? 0).toBe(0);
    expect(binary?.deletions ?? 0).toBe(0);
    expect(natMap['text.txt']?.additions).toBe(1);
  });

  // ─── getSingleFileDiff ───────────────────────────────────────

  test('getSingleFileDiff: unstaged modification hunk counts match CLI', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'file.txt'), 'a\nb\nc\n');
    commitAll(repo, 'init');
    writeFileSync(resolve(repo, 'file.txt'), 'a\nb\nc\nd\n');

    const cli = await runCli(() => getSingleFileDiff(repo, 'file.txt', false));
    const native = await runNative(() => getSingleFileDiff(repo, 'file.txt', false));

    expect(cli.isOk() && native.isOk()).toBe(true);
    if (!cli.isOk() || !native.isOk()) return;

    expect(countUnifiedDiffLines(native.value)).toEqual(countUnifiedDiffLines(cli.value));
    expect(countUnifiedDiffLines(native.value).additions).toBe(1);
  });

  test('getSingleFileDiff: staged modification hunk counts match CLI', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'file.txt'), 'a\nb\nc\n');
    commitAll(repo, 'init');
    writeFileSync(resolve(repo, 'file.txt'), 'a\nb\nc\nd\ne\n');
    executeSync('git', ['add', 'file.txt'], { cwd: repo });

    const cli = await runCli(() => getSingleFileDiff(repo, 'file.txt', true));
    const native = await runNative(() => getSingleFileDiff(repo, 'file.txt', true));

    expect(cli.isOk() && native.isOk()).toBe(true);
    if (!cli.isOk() || !native.isOk()) return;

    expect(countUnifiedDiffLines(native.value)).toEqual(countUnifiedDiffLines(cli.value));
    expect(countUnifiedDiffLines(native.value).additions).toBe(2);
  });

  // The line-level staging of the client sends parts of this diff back to `git apply`.
  test('getSingleFileDiff: git applies the native diff, the missing last newline included', async () => {
    const repo = initRepo();
    const cases = [
      ['a\nb', 'a\nb\nc\n'],
      ['a\nb\n', 'a\nb'],
      ['a\nb', 'A\nb'],
      ['a\nb', 'a\nc'],
      ['', 'a'],
    ] as const;
    for (const [n, [before]] of cases.entries()) writeFileSync(resolve(repo, `${n}.txt`), before);
    commitAll(repo, 'init');
    for (const [n, [, after]] of cases.entries()) writeFileSync(resolve(repo, `${n}.txt`), after);
    writeFileSync(resolve(repo, 'new.sh'), '#!/bin/sh');
    chmodSync(resolve(repo, 'new.sh'), 0o755);

    const files = [...cases.keys()].map((n) => `${n}.txt`);
    for (const file of [...files, 'new.sh']) {
      const diff = (await runNative(() => getSingleFileDiff(repo, file, false)))._unsafeUnwrap();
      await gitWrite(['apply', '--cached', '--recount', '-'], { cwd: repo, stdin: diff });
    }

    const { stdout } = await gitRead(['diff', '--name-only'], { cwd: repo });
    expect(stdout).toBe('');
    if (process.platform !== 'win32') {
      const mode = await gitRead(['ls-files', '-s', 'new.sh'], { cwd: repo });
      expect(mode.stdout).toStartWith('100755');
    }
  });

  // ─── getLog / getCommitBody ──────────────────────────────────

  test('getLog: newest first across a merge, like the CLI', async () => {
    const repo = initRepo();
    const commitAt = async (file: string, hour: number) => {
      writeFileSync(resolve(repo, file), file);
      await gitWrite(['add', '-A'], { cwd: repo });
      const date = `2026-01-01T${String(hour).padStart(2, '0')}:00:00Z`;
      await gitWrite(['commit', '-m', file, '--date', date], {
        cwd: repo,
        env: { ...process.env, GIT_COMMITTER_DATE: date },
      });
    };
    await commitAt('base', 1);
    await gitWrite(['checkout', '-b', 'side'], { cwd: repo });
    await commitAt('side-old', 2);
    await commitAt('side-old-2', 3);
    await gitWrite(['checkout', 'master'], { cwd: repo });
    await commitAt('main-new', 4);
    await commitAt('main-new-2', 5);
    await gitWrite(['merge', '--no-ff', '-m', 'merge', 'side'], { cwd: repo });

    // A limit that cuts the walk: the wrong order also picks the wrong commits.
    for (const limit of [3, 10]) {
      const cli = await runCli(() => getLog(repo, limit));
      const native = await runNative(() => getLog(repo, limit));
      const subjects = native._unsafeUnwrap().map((entry) => entry.message);
      expect(subjects).toEqual(cli._unsafeUnwrap().map((entry) => entry.message));
      expect(subjects.slice(0, 3)).toEqual(['merge', 'main-new-2', 'main-new']);
    }
  });

  test('getLog: commits of the same second keep the order of the CLI', async () => {
    const repo = initRepo('log-same-second');
    const date = '2026-01-01T00:00:00Z';
    const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
    const commitEmpty = (name: string) =>
      gitWrite(['commit', '--allow-empty', '-m', name], { cwd: repo, env });
    await commitEmpty('base');
    const sides = ['a', 'b', 'c', 'd', 'e'];
    for (const side of sides) {
      await gitWrite(['checkout', '-b', side, 'master'], { cwd: repo });
      await commitEmpty(`${side}1`);
      await commitEmpty(`${side}2`);
    }
    const parents = sides.flatMap((side) => ['-p', side]);
    const merge = await gitWrite(['commit-tree', 'a^{tree}', ...parents, '-m', 'merge'], {
      cwd: repo,
      env,
    });
    await gitWrite(['reset', '--hard', merge.stdout.trim()], { cwd: repo });

    for (let limit = 1; limit <= 12; limit++) {
      const cli = (await runCli(() => getLog(repo, limit)))._unsafeUnwrap();
      const native = (await runNative(() => getLog(repo, limit)))._unsafeUnwrap();
      expect(native.map((entry) => entry.message)).toEqual(cli.map((entry) => entry.message));
    }

    const shallow = resolve(TMP, 'log-shallow');
    await gitWrite(['clone', '--depth', '2', `file://${repo}`, shallow], { cwd: TMP });
    const cut = (await runNative(() => getLog(shallow, 20)))._unsafeUnwrap();
    expect(cut.map((entry) => entry.message)).toEqual(['merge', 'a2', 'b2', 'c2', 'd2', 'e2']);
  });

  test('getLog: commit metadata matches CLI', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'a.txt'), 'a\n');
    commitAll(repo, 'first');
    writeFileSync(resolve(repo, 'b.txt'), 'b\n');
    commitAll(repo, 'second');

    const cli = await runCli(() => getLog(repo, 2));
    const native = await runNative(() => getLog(repo, 2));

    expect(cli.isOk() && native.isOk()).toBe(true);
    if (!cli.isOk() || !native.isOk()) return;

    expect(native.value.length).toBe(cli.value.length);
    for (let i = 0; i < cli.value.length; i++) {
      expect(native.value[i].hash).toBe(cli.value[i].hash);
      expect(native.value[i].shortHash).toBe(cli.value[i].shortHash);
      expect(native.value[i].author).toBe(cli.value[i].author);
      expect(native.value[i].authoredAt).toBe(cli.value[i].authoredAt);
      expect(native.value[i].message).toBe(cli.value[i].message);
      expect(native.value[i].body).toBe(cli.value[i].body);
    }
  });

  test('getCommitBody: multi-paragraph body matches CLI', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'a.txt'), 'a\n');
    executeSync('git', ['add', 'a.txt'], { cwd: repo });
    executeSync(
      'git',
      ['commit', '-m', 'subject line', '-m', 'body paragraph one', '-m', 'body paragraph two'],
      { cwd: repo },
    );
    const hash = executeSync('git', ['rev-parse', 'HEAD'], { cwd: repo }).stdout.trim();

    const cli = await runCli(() => getCommitBody(repo, hash));
    const native = await runNative(() => getCommitBody(repo, hash));

    expect(cli.isOk() && native.isOk()).toBe(true);
    if (!cli.isOk() || !native.isOk()) return;

    expect(native.value).toBe(cli.value);
    expect(native.value).toContain('body paragraph one');
    expect(native.value).toContain('body paragraph two');
  });

  // ─── checkIgnore / listUnmergedFiles ─────────────────────────

  test('checkIgnore: ignored paths match git check-ignore', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, '.gitignore'), '*.log\nbuild/\n');
    writeFileSync(resolve(repo, 'kept.txt'), 'k\n');
    commitAll(repo, 'init');

    const paths = ['kept.txt', 'debug.log', 'build/out.txt', 'also.txt'];
    const cli = await runCli(async () => cliCheckIgnore(repo, paths));
    const native = await nativeCheckIgnore(repo, paths);

    expect(native.sort()).toEqual(cli.sort());
    expect(new Set(native)).toEqual(new Set(['debug.log', 'build/out.txt']));
  });

  test('listUnmergedFiles: merge conflict paths match git ls-files --unmerged', async () => {
    const repo = initRepo();
    initMergeConflict(repo);

    const cli = await runCli(async () => cliListUnmergedFiles(repo));
    const native = await nativeListUnmergedFiles(repo);

    expect(native).toEqual(cli);
    expect(native).toEqual(['conflict.txt']);
  });

  // ─── stash ───────────────────────────────────────────────────

  test('stashShow: stashed file stats match git stash show --numstat', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'stashed.txt'), 'before\n');
    commitAll(repo, 'init');
    writeFileSync(resolve(repo, 'stashed.txt'), 'before\nafter\n');
    writeFileSync(resolve(repo, 'extra.txt'), 'new\n');
    executeSync('git', ['stash', 'push', '-m', 'parity stash', '--', 'stashed.txt', 'extra.txt'], {
      cwd: repo,
      reject: false,
    });

    const cli = await runCli(() => stashShow(repo, 'stash@{0}'));
    const native = await runNative(() => stashShow(repo, 'stash@{0}'));

    expect(cli.isOk() && native.isOk()).toBe(true);
    if (!cli.isOk() || !native.isOk()) return;

    const byPath = (files: typeof cli.value) => Object.fromEntries(files.map((f) => [f.path, f]));
    const cliMap = byPath(cli.value);
    const natMap = byPath(native.value);

    expect(Object.keys(natMap).sort()).toEqual(Object.keys(cliMap).sort());
    for (const path of Object.keys(cliMap)) {
      expect(natMap[path].additions).toBe(cliMap[path].additions);
      expect(natMap[path].deletions).toBe(cliMap[path].deletions);
    }
  });

  test('stashFileDiff: stashed file hunk counts match CLI', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'stashed.txt'), 'line1\n');
    commitAll(repo, 'init');
    writeFileSync(resolve(repo, 'stashed.txt'), 'line1\nline2\nline3\n');
    executeSync('git', ['stash', 'push', '-m', 'parity stash', '--', 'stashed.txt'], {
      cwd: repo,
      reject: false,
    });

    const cli = await runCli(() => stashFileDiff(repo, 'stash@{0}', 'stashed.txt'));
    const native = await runNative(() => stashFileDiff(repo, 'stash@{0}', 'stashed.txt'));

    expect(cli.isOk() && native.isOk()).toBe(true);
    if (!cli.isOk() || !native.isOk()) return;

    expect(countUnifiedDiffLines(native.value)).toEqual(countUnifiedDiffLines(cli.value));
    expect(countUnifiedDiffLines(native.value).additions).toBe(2);
  });

  // ─── getFullContextFileDiff / getCommitFileDiff ──────────────

  test('getFullContextFileDiff: unstaged modification hunk counts match CLI', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'file.txt'), 'a\nb\nc\n');
    commitAll(repo, 'init');
    writeFileSync(resolve(repo, 'file.txt'), 'a\nb\nc\nd\ne\n');

    const cli = await runCli(() => getFullContextFileDiff(repo, 'file.txt', false));
    const native = await runNative(() => getFullContextFileDiff(repo, 'file.txt', false));

    expect(cli.isOk() && native.isOk()).toBe(true);
    if (!cli.isOk() || !native.isOk()) return;

    expect(countUnifiedDiffLines(native.value)).toEqual(countUnifiedDiffLines(cli.value));
    expect(countUnifiedDiffLines(native.value).additions).toBe(2);
  });

  test('getCommitFileDiff: commit file hunk counts match CLI', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'file.txt'), 'a\nb\nc\n');
    commitAll(repo, 'init');
    writeFileSync(resolve(repo, 'file.txt'), 'a\nb\nc\nd\ne\n');
    commitAll(repo, 'second');
    const hash = executeSync('git', ['rev-parse', 'HEAD'], { cwd: repo }).stdout.trim();

    const cli = await runCli(() => getCommitFileDiff(repo, hash, 'file.txt'));
    const native = await runNative(() => getCommitFileDiff(repo, hash, 'file.txt'));

    expect(cli.isOk() && native.isOk()).toBe(true);
    if (!cli.isOk() || !native.isOk()) return;

    expect(countUnifiedDiffLines(native.value)).toEqual(countUnifiedDiffLines(cli.value));
    expect(countUnifiedDiffLines(native.value).additions).toBe(2);
  });

  // ─── stashList ───────────────────────────────────────────────

  test('stashList: stash index and message match CLI', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'tracked.txt'), 'v1\n');
    commitAll(repo, 'init');
    writeFileSync(resolve(repo, 'tracked.txt'), 'v1\nv2\n');
    executeSync('git', ['stash', 'push', '-m', 'first stash'], { cwd: repo, reject: false });
    writeFileSync(resolve(repo, 'tracked.txt'), 'v1\nv2\nv3\n');
    executeSync('git', ['stash', 'push', '-m', 'second stash'], { cwd: repo, reject: false });

    const cli = await runCli(() => stashList(repo));
    const native = await runNative(() => stashList(repo));

    expect(cli.isOk() && native.isOk()).toBe(true);
    if (!cli.isOk() || !native.isOk()) return;

    expect(native.value.length).toBe(cli.value.length);
    expect(native.value.length).toBe(2);
    for (let i = 0; i < cli.value.length; i++) {
      expect(native.value[i].index).toBe(cli.value[i].index);
      expect(native.value[i].message).toBe(cli.value[i].message);
    }
  });

  // ─── listFiles ───────────────────────────────────────────────

  test('listFiles: tracked, ignored, and heavy-dir filtering match CLI', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'src.ts'), 'export {};\n');
    writeFileSync(resolve(repo, '.gitignore'), 'node_modules\nLibrary\n.env\n');
    writeFileSync(resolve(repo, '.env'), 'SECRET=1\n');
    mkdirSync(resolve(repo, 'node_modules/pkg'), { recursive: true });
    writeFileSync(resolve(repo, 'node_modules/pkg/index.js'), 'noop\n');
    mkdirSync(resolve(repo, 'src'), { recursive: true });
    writeFileSync(resolve(repo, 'src/app.ts'), 'app\n');
    commitAll(repo, 'init');

    const cli = await runCli(async () => cliListFiles(repo));
    const native = await nativeListFiles(repo);

    expect(native).toEqual(cli);
    expect(native).toContain('src.ts');
    expect(native).toContain('.env');
    expect(native).toContain('src/app.ts');
    expect(native.some((f) => f.startsWith('node_modules/'))).toBe(false);
  });

  // ─── getBlame ────────────────────────────────────────────────

  test('getBlame: attributes each line to the commit that introduced it', async () => {
    const repo = initRepo();
    const file = resolve(repo, 'app.ts');

    writeFileSync(file, 'line one\nline two\n');
    commitAll(repo, 'first');
    const firstHash = executeSync('git', ['rev-parse', 'HEAD'], { cwd: repo }).stdout.trim();

    writeFileSync(file, 'line one\nline two\nline three\n');
    commitAll(repo, 'second');
    const secondHash = executeSync('git', ['rev-parse', 'HEAD'], { cwd: repo }).stdout.trim();

    const result = await getBlame(file);
    expect(result.isOk()).toBe(true);
    if (result.isErr()) return;
    const blame = result.value;

    expect(blame.blamedLineCount).toBe(3);

    // Flatten hunks into a per-line commit map.
    const lineCommit = new Map<number, string>();
    for (const h of blame.hunks) {
      for (let l = h.startLine; l < h.startLine + h.lineCount; l++) lineCommit.set(l, h.commitHash);
    }
    expect(lineCommit.get(1)).toBe(firstHash);
    expect(lineCommit.get(2)).toBe(firstHash);
    expect(lineCommit.get(3)).toBe(secondHash);

    // Commit metadata surfaced for the gutter/hover.
    const third = blame.hunks.find((h) => h.startLine === 3);
    expect(third?.author).toBe('Test');
    expect(third?.summary).toBe('second');
    expect(third?.shortHash).toBe(secondHash.slice(0, 7));
  });

  test('getBlame: untracked file returns an error (no blame to show)', async () => {
    const repo = initRepo();
    writeFileSync(resolve(repo, 'tracked.ts'), 'export {};\n');
    commitAll(repo, 'init');

    const untracked = resolve(repo, 'untracked.ts');
    writeFileSync(untracked, 'fresh\n');

    const result = await getBlame(untracked);
    expect(result.isErr()).toBe(true);
  });

  // ─── merge-commit rev_walk parity (status_summary + branch_summary) ──

  test('getStatusSummary + getCommittedBranchSummary: merge commits match CLI rev-list counts', async () => {
    const bare = resolve(TMP, 'merge-bare.git');
    mkdirSync(bare, { recursive: true });
    executeSync('git', ['init', '--bare', '-b', 'master'], { cwd: bare });

    const repo = initRepo('merge-repo');
    executeSync('git', ['remote', 'add', 'origin', bare], { cwd: repo });
    writeFileSync(resolve(repo, 'base.txt'), 'v1\n');
    commitAll(repo, 'base');
    executeSync('git', ['push', '-u', 'origin', 'master'], { cwd: repo });

    // Create a feature branch, diverge master, and merge master into feature.
    executeSync('git', ['checkout', '-b', 'feat'], { cwd: repo });
    writeFileSync(resolve(repo, 'feat1.txt'), 'a\n');
    commitAll(repo, 'feat 1');
    executeSync('git', ['push', '-u', 'origin', 'feat'], { cwd: repo });

    executeSync('git', ['checkout', 'master'], { cwd: repo });
    writeFileSync(resolve(repo, 'master2.txt'), 'm2\n');
    commitAll(repo, 'master 2');
    executeSync('git', ['push', 'origin', 'master'], { cwd: repo });

    executeSync('git', ['checkout', 'feat'], { cwd: repo });
    executeSync('git', ['merge', '--no-ff', 'master', '-m', 'merge master into feat'], {
      cwd: repo,
    });
    writeFileSync(resolve(repo, 'feat2.txt'), 'b\n');
    commitAll(repo, 'feat 2');

    const cliStatus = (await runCli(() => getStatusSummary(repo, 'master', repo)))._unsafeUnwrap();
    const nativeStatus = (
      await runNative(() => getStatusSummary(repo, 'master', repo))
    )._unsafeUnwrap();
    expect(nativeStatus).toEqual(cliStatus);
    expect(nativeStatus.unpushedCommitCount).toBe(2); // merge commit + feat 2
    expect(nativeStatus.unpulledCommitCount).toBe(0);

    const cliBranch = (
      await runCli(() => getCommittedBranchSummary(repo, 'master', 'feat'))
    )._unsafeUnwrap();
    const nativeBranch = (
      await runNative(() => getCommittedBranchSummary(repo, 'master', 'feat'))
    )._unsafeUnwrap();
    expect(nativeBranch).toEqual(cliBranch);
    expect(nativeBranch.unpushedCommitCount).toBe(2);
    expect(nativeBranch.unpulledCommitCount).toBe(0);
  });

  // ─── getUnpulledHashes ───────────────────────────────────────

  test('getUnpulledHashes: matches CLI when remote is ahead of local branch', async () => {
    const bare = resolve(TMP, 'unpulled-bare.git');
    mkdirSync(bare, { recursive: true });
    executeSync('git', ['init', '--bare', '-b', 'master'], { cwd: bare });

    const repoA = initRepo('unpulled-a');
    executeSync('git', ['remote', 'add', 'origin', bare], { cwd: repoA });
    writeFileSync(resolve(repoA, 'a.txt'), '1\n');
    commitAll(repoA, 'init');
    executeSync('git', ['push', '-u', 'origin', 'master'], { cwd: repoA });

    const repoB = resolve(TMP, 'unpulled-b');
    executeSync('git', ['clone', bare, repoB], { cwd: TMP });
    executeSync('git', ['config', 'user.email', 'test@test.com'], { cwd: repoB });
    executeSync('git', ['config', 'user.name', 'Test'], { cwd: repoB });
    writeFileSync(resolve(repoB, 'b.txt'), '2\n');
    commitAll(repoB, 'remote commit 1');
    writeFileSync(resolve(repoB, 'c.txt'), '3\n');
    commitAll(repoB, 'remote commit 2');
    executeSync('git', ['push', 'origin', 'master'], { cwd: repoB });

    executeSync('git', ['fetch', 'origin'], { cwd: repoA });

    const cli = (await runCli(() => getUnpulledHashes(repoA)))._unsafeUnwrap();
    const native = (await runNative(() => getUnpulledHashes(repoA)))._unsafeUnwrap();
    expect(native.size).toBe(2);
    expect([...native].sort()).toEqual([...cli].sort());
  });

  // ─── getUnpushedHashes ───────────────────────────────────────

  test('getUnpushedHashes: the local commits of every checkout, from any of them', async () => {
    const bare = resolve(TMP, 'unpushed-bare.git');
    mkdirSync(bare, { recursive: true });
    executeSync('git', ['init', '--bare', '-b', 'master'], { cwd: bare });
    const repo = initRepo('unpushed-main');
    executeSync('git', ['remote', 'add', 'origin', bare], { cwd: repo });
    writeFileSync(resolve(repo, 'a.txt'), '1\n');
    commitAll(repo, 'pushed');
    executeSync('git', ['push', '-u', 'origin', 'master'], { cwd: repo });
    const headOf = (cwd: string) =>
      executeSync('git', ['rev-parse', 'HEAD'], { cwd }).stdout.trim();

    // One commit on a linked branch, one on a detached HEAD, one on master.
    const linked = resolve(TMP, 'unpushed-linked');
    executeSync('git', ['worktree', 'add', '-b', 'feature', linked], { cwd: repo });
    writeFileSync(resolve(linked, 'b.txt'), '2\n');
    commitAll(linked, 'on a branch');
    const detached = resolve(TMP, 'unpushed-detached');
    executeSync('git', ['worktree', 'add', '--detach', detached], { cwd: repo });
    writeFileSync(resolve(detached, 'c.txt'), '3\n');
    commitAll(detached, 'on no branch');
    writeFileSync(resolve(repo, 'd.txt'), '4\n');
    commitAll(repo, 'on master');

    const expected = [repo, linked, detached].map(headOf).sort();
    for (const cwd of [repo, linked, detached]) {
      const cli = (await runCli(() => getUnpushedHashes(cwd)))._unsafeUnwrap();
      const native = (await runNative(() => getUnpushedHashes(cwd)))._unsafeUnwrap();
      expect([...cli].sort()).toEqual(expected);
      expect([...native].sort()).toEqual(expected);
    }
  });

  // ─── getBranchUncommittedStats ───────────────────────────────

  test('getBranchUncommittedStats: matches CLI across main checkout and linked worktrees', async () => {
    const repo = initRepo('uncommitted-main');
    writeFileSync(resolve(repo, 'tracked.txt'), 'one\ntwo\n');
    commitAll(repo, 'init');

    const wtDirty = resolve(TMP, 'uncommitted-wt-dirty');
    const wtClean = resolve(TMP, 'uncommitted-wt-clean');
    executeSync('git', ['worktree', 'add', '-b', 'dirty-branch', wtDirty], { cwd: repo });
    executeSync('git', ['worktree', 'add', '-b', 'clean-branch', wtClean], { cwd: repo });

    // Dirty main checkout + dirty worktree; clean worktree stays clean.
    writeFileSync(resolve(repo, 'tracked.txt'), 'one\ntwo\nthree\n');
    writeFileSync(resolve(wtDirty, 'new-file.txt'), 'alpha\nbeta\n');

    const cliAll = (await runCli(() => getBranchUncommittedStats(repo)))._unsafeUnwrap();
    const nativeAll = (await runNative(() => getBranchUncommittedStats(repo)))._unsafeUnwrap();
    expect(nativeAll).toEqual(cliAll);
    expect(nativeAll.map((s) => s.branch)).toEqual(['master', 'dirty-branch']);

    const cliFiltered = (
      await runCli(() => getBranchUncommittedStats(repo, ['dirty-branch']))
    )._unsafeUnwrap();
    const nativeFiltered = (
      await runNative(() => getBranchUncommittedStats(repo, ['dirty-branch']))
    )._unsafeUnwrap();
    expect(nativeFiltered).toEqual(cliFiltered);
    expect(nativeFiltered).toHaveLength(1);
    expect(nativeFiltered[0]).toMatchObject({
      branch: 'dirty-branch',
      isCurrent: false,
      filesChanged: 1,
      linesAdded: 2,
      linesDeleted: 0,
    });
  });
});
