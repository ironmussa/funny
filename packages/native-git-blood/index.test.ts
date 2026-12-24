// The Blood module against the git CLI. Skipped until build.sh has built it.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'child_process';
import { existsSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const built = existsSync(join(import.meta.dir, 'native-git-blood.node'));

describe.skipIf(!built)('native-git-blood', () => {
  const blood = built ? require('./index.js') : null;
  let dir = '';
  let repo = '';
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const commit = (file: string, text: string, message: string) => {
    writeFileSync(join(repo, file), text);
    git('add', '-A');
    git('commit', '-qm', message);
  };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'native-git-blood-'));
    repo = dir;
    git('init', '-qb', 'main');
    git('config', 'user.email', 'test@test.com');
    git('config', 'user.name', 'Tést');
    commit('a.txt', 'one\ntwo\n', 'first');
    git('checkout', '-qb', 'feature/x');
    commit('b.txt', 'b\n', 'side');
    git('checkout', '-q', 'main');
    commit('a.txt', 'one\n2\nthree\n', 'second\n\nWith a body.\n');
    git('merge', '-q', '--no-ff', '-m', 'merge', 'feature/x');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD~1');
    git('update-ref', 'refs/remotes/origin/only-remote', 'HEAD');
    git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test('getCommitFiles: a commit shared out among workers lists every file once', async () => {
    const base = mkdtempSync(join(tmpdir(), 'native-git-blood-many-'));
    const run = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
        cwd: base,
        encoding: 'utf8',
      });
    const writeAll = (lines: (i: number) => number) => {
      for (let i = 0; i < 90; i++) writeFileSync(join(base, `f${i}`), 'x\n'.repeat(lines(i)));
    };
    try {
      run('init', '-qb', 'main');
      writeAll((i) => i + 1);
      run('add', '-A');
      run('commit', '-qm', 'first');
      writeAll((i) => 2 * i + 2);
      run('commit', '-qam', 'second');
      const files = await blood.getCommitFiles(base, 'HEAD');
      const rows = files.map(
        (f: { path: string; additions: number; deletions: number }) =>
          `${f.additions}\t${f.deletions}\t${f.path}`,
      );
      expect(rows).toHaveLength(90);
      expect(rows).toEqual(run('show', '--format=', '--numstat', 'HEAD').trim().split('\n'));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test('getUncommittedStats: staged, removed, new, ignored, binary and link changes', async () => {
    const base = mkdtempSync(join(tmpdir(), 'native-git-blood-status-'));
    const run = (...args: string[]) => execFileSync('git', args, { cwd: base, encoding: 'utf8' });
    const write = (file: string, text: string) => writeFileSync(join(base, file), text);
    const stats = () => blood.getUncommittedStats(base);
    try {
      run('init', '-qb', 'main');
      run('config', 'user.email', 'test@test.com');
      run('config', 'user.name', 'Test');
      write('new.txt', 'a\nb');
      // No commit yet: everything is new.
      expect(await stats()).toEqual({ filesChanged: 1, linesAdded: 2, linesDeleted: 0 });

      write('.gitattributes', '*.dat binary\n');
      write('.gitignore', '*.log\n');
      write('gone.txt', '1\n2\n3\n');
      write('data.dat', 'x\n');
      symlinkSync('new.txt', join(base, 'link'));
      run('add', '-A');
      run('commit', '-qm', 'first');
      expect(await stats()).toEqual({ filesChanged: 0, linesAdded: 0, linesDeleted: 0 });

      // Removed from the index: the Rust module does not count it.
      run('rm', '-q', 'gone.txt');
      expect(await stats()).toEqual({ filesChanged: 1, linesAdded: 0, linesDeleted: 3 });

      // Staged and then changed again is one file.
      write('new.txt', 'a\nb\n');
      run('add', 'new.txt');
      write('new.txt', 'a\nb\nc\n');
      expect(await stats()).toEqual({ filesChanged: 2, linesAdded: 2, linesDeleted: 4 });

      // Files that count and add no lines, and one that does not count.
      write('data.dat', 'y\nz\n');
      write('zero', '\0\n');
      write('x.log', 'ignored\n');
      expect(await stats()).toEqual({ filesChanged: 4, linesAdded: 2, linesDeleted: 4 });

      unlinkSync(join(base, 'link'));
      symlinkSync('data.dat', join(base, 'link'));
      expect(await stats()).toEqual({ filesChanged: 5, linesAdded: 3, linesDeleted: 5 });
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test('getUncommittedStats: a submodule with changes of its own counts once', async () => {
    const base = mkdtempSync(join(tmpdir(), 'native-git-blood-sub-'));
    const sub = join(base, 'sub');
    const run = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
        cwd,
        stdio: 'pipe',
      });
    try {
      run(base, 'init', '-qb', 'main');
      run(base, 'init', '-qb', 'main', 'sub');
      writeFileSync(join(sub, 'f'), '1\n');
      run(sub, 'add', 'f');
      run(sub, 'commit', '-qm', 'sub');
      run(base, 'add', 'sub');
      run(base, 'commit', '-qm', 'base');
      expect((await blood.getUncommittedStats(base)).filesChanged).toBe(0);
      writeFileSync(join(sub, 'f'), '2\n');
      expect((await blood.getUncommittedStats(base)).filesChanged).toBe(1);
      run(sub, 'commit', '-qam', 'more');
      expect((await blood.getUncommittedStats(base)).filesChanged).toBe(1);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  const checkReads = async () => {
    expect(await blood.getCurrentBranch(repo)).toBe('main');
    expect(await blood.getDefaultBranch(repo)).toBe('main');
    expect(await blood.listBranches(repo)).toEqual(['feature/x', 'main', 'only-remote']);
    expect(await blood.listBranchesDetailed(repo)).toEqual([
      { name: 'feature/x', isLocal: true, isRemote: false },
      { name: 'main', isLocal: true, isRemote: true },
      { name: 'only-remote', isLocal: false, isRemote: true },
    ]);
    const log = await blood.getLog(repo, 10);
    expect(log.map((e: { hash: string }) => e.hash).sort()).toEqual(
      git('log', '--format=%H').split('\n').sort(),
    );
    expect(log[0]).toMatchObject({ author: 'Tést', message: 'merge', body: '' });
    expect(await blood.getCommitBody(repo, 'HEAD~1')).toBe('With a body.');
    expect(await blood.getCommitFiles(repo, 'HEAD~1')).toEqual([
      { path: 'a.txt', status: 'modified', additions: 2, deletions: 1 },
    ]);
    expect(await blood.isAncestor(repo, 'feature/x', 'main')).toBe(true);
    expect(await blood.isAncestor(repo, 'main', 'feature/x')).toBe(false);
    expect(await blood.getUnpulledHashes(repo)).toEqual([]);
  };

  test('reads loose objects and refs like git', checkReads);

  test('reads the same after gc packs them', async () => {
    git('gc', '-q');
    await checkReads();
  });

  test('lists commits only a remote has', async () => {
    const id = git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'remote');
    git('update-ref', 'refs/remotes/origin/ahead', id);
    expect(await blood.getUnpulledHashes(repo)).toEqual([id]);
  });

  test('leaves submodules out of the commit files, like the Rust module', async () => {
    git('update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},sub`);
    git('commit', '-qm', 'submodule');
    expect(await blood.getCommitFiles(repo, 'HEAD')).toEqual([]);
    git('reset', '-q', '--hard', 'HEAD~1');
  });

  test('rejects instead of crashing when the call fails', async () => {
    await expect(blood.getLog(join(dir, 'missing'), 1)).rejects.toThrow('NotARepo');
    await expect(blood.getCommitBody(repo, 'no-such-rev')).rejects.toThrow();
  });

  // funny turns worktreeConfig on for sparse worktrees; Blood's git package refuses it.
  test('known gap: refuses a repository with extensions.worktreeConfig', async () => {
    git('config', 'core.repositoryformatversion', '1');
    git('config', 'extensions.worktreeConfig', 'true');
    await expect(blood.getCurrentBranch(repo)).rejects.toThrow('UnsupportedFormat');
  });
});
