// The Blood module against the git CLI. Skipped until build.sh has built it.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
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
