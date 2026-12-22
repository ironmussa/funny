import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { pushSandboxBackup, restoreSandboxBackup } from '../../services/sandbox-backup-git.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'funny-backup-test-'));
  dirs.push(dir);
  return dir;
}

async function clone(origin: string): Promise<string> {
  const cwd = await tempDir();
  git(cwd, 'clone', '--quiet', origin, '.');
  git(cwd, 'config', 'user.name', 'Funny Tests');
  git(cwd, 'config', 'user.email', 'tests@example.com');
  return cwd;
}

/** A bare "GitHub" with one commit on main, and a sandbox's clone of it. */
async function setup() {
  const origin = await tempDir();
  git(origin, 'init', '--quiet', '--bare', '--initial-branch=main');
  const cwd = await clone(origin);
  git(cwd, 'checkout', '--quiet', '-B', 'main');
  await writeFile(join(cwd, 'app.txt'), 'one\n');
  await writeFile(join(cwd, 'old.txt'), 'old\n');
  await writeFile(join(cwd, '.gitignore'), '.env\n');
  git(cwd, 'add', '.');
  git(cwd, 'commit', '--quiet', '-m', 'initial');
  git(cwd, 'push', '--quiet', 'origin', 'main');
  return { origin, cwd, remote: { url: origin, env: undefined } };
}

const read = (cwd: string, file: string) => readFile(join(cwd, file), 'utf8');

describe('sandbox backup', () => {
  test('a new sandbox gets back commits, branches, staged and uncommitted work', async () => {
    const { origin, cwd, remote } = await setup();
    git(cwd, 'branch', 'side');
    git(cwd, 'checkout', '--quiet', '-b', 'feature/login');
    await writeFile(join(cwd, 'app.txt'), 'two\n');
    git(cwd, 'commit', '--quiet', '-am', 'never pushed');
    await writeFile(join(cwd, 'staged.txt'), 'staged\n');
    git(cwd, 'add', 'staged.txt');
    await writeFile(join(cwd, 'app.txt'), 'three\n');
    await writeFile(join(cwd, 'new.txt'), 'untracked\n');
    await writeFile(join(cwd, '.env'), 'SECRET=1\n');
    await rm(join(cwd, 'old.txt'));
    const state = () => [
      git(cwd, 'status', '--porcelain=v2', '--branch'),
      git(cwd, 'for-each-ref', '--format=%(refname) %(objectname)'),
    ];
    const before = state();

    const pushed = await pushSandboxBackup({ threadId: 't1', cwd, remote });
    expect(pushed._unsafeUnwrap().pushed).toBe(true);
    // The copy leaves the sandbox as it was, and adds no branch to the repository.
    expect(state()).toEqual(before);
    expect(git(origin, 'for-each-ref', '--format=%(refname)').split('\n')).toEqual([
      'refs/funny/backup/t1',
      'refs/heads/main',
    ]);

    const next = await clone(origin);
    const restored = await restoreSandboxBackup({ threadId: 't1', cwd: next, remote });
    expect(restored._unsafeUnwrap().found).toBe(true);
    expect(git(next, 'symbolic-ref', '--short', 'HEAD')).toBe('feature/login');
    for (const name of ['HEAD', 'main', 'side', 'feature/login']) {
      expect(git(next, 'rev-parse', name)).toBe(git(cwd, 'rev-parse', name));
    }
    expect(git(next, 'status', '--porcelain')).toBe(git(cwd, 'status', '--porcelain'));
    expect(await read(next, 'app.txt')).toBe('three\n');
    expect(await read(next, 'new.txt')).toBe('untracked\n');
    expect(existsSync(join(next, 'old.txt'))).toBe(false);
    // Ignored files are not copied.
    expect(existsSync(join(next, '.env'))).toBe(false);
    expect(git(next, 'for-each-ref', 'refs/funny')).toBe('');
  });

  test('a later copy replaces the earlier one, and the same work is not sent again', async () => {
    const { origin, cwd, remote } = await setup();
    await writeFile(join(cwd, 'app.txt'), 'first\n');
    const first = (await pushSandboxBackup({ threadId: 't1', cwd, remote }))._unsafeUnwrap();
    const same = await pushSandboxBackup({
      threadId: 't1',
      cwd,
      remote,
      previous: first.fingerprint,
    });
    expect(same._unsafeUnwrap()).toEqual({ fingerprint: first.fingerprint, pushed: false });

    // Not a descendant of the first copy: it replaces it anyway.
    await writeFile(join(cwd, 'app.txt'), 'second\n');
    await pushSandboxBackup({ threadId: 't1', cwd, remote, previous: first.fingerprint });
    const next = await clone(origin);
    await restoreSandboxBackup({ threadId: 't1', cwd: next, remote });
    expect(await read(next, 'app.txt')).toBe('second\n');
  });

  test("does not run the project's push hooks", async () => {
    const { cwd, remote } = await setup();
    const hook = join(cwd, '.git', 'hooks', 'pre-push');
    await writeFile(hook, '#!/bin/sh\nexit 1\n');
    await chmod(hook, 0o755);
    expect((await pushSandboxBackup({ threadId: 't1', cwd, remote })).isOk()).toBe(true);
  });

  test('restores work that was not on a branch', async () => {
    const { origin, cwd, remote } = await setup();
    git(cwd, 'checkout', '--quiet', '--detach');
    git(cwd, 'commit', '--quiet', '--allow-empty', '-m', 'detached');
    await pushSandboxBackup({ threadId: 't1', cwd, remote });
    const next = await clone(origin);
    await restoreSandboxBackup({ threadId: 't1', cwd: next, remote });
    expect(git(next, 'rev-parse', 'HEAD')).toBe(git(cwd, 'rev-parse', 'HEAD'));
    expect(() => git(next, 'symbolic-ref', '--quiet', 'HEAD')).toThrow();
  });

  test('copies a repository that has no commit yet', async () => {
    const origin = await tempDir();
    git(origin, 'init', '--quiet', '--bare', '--initial-branch=main');
    const cwd = await clone(origin);
    const remote = { url: origin, env: undefined };
    await writeFile(join(cwd, 'draft.txt'), 'draft\n');
    expect((await pushSandboxBackup({ threadId: 't1', cwd, remote })).isOk()).toBe(true);
    const next = await clone(origin);
    await restoreSandboxBackup({ threadId: 't1', cwd: next, remote });
    expect(await read(next, 'draft.txt')).toBe('draft\n');
  });

  test('tells "there is no copy" apart from a repository that does not answer', async () => {
    const { origin, cwd, remote } = await setup();
    const none = await restoreSandboxBackup({ threadId: 'other', cwd, remote });
    expect(none._unsafeUnwrap()).toEqual({ found: false });
    const gone = { url: `${origin}-gone`, env: undefined };
    expect((await restoreSandboxBackup({ threadId: 't1', cwd, remote: gone })).isErr()).toBe(true);
    expect((await pushSandboxBackup({ threadId: 't1', cwd, remote: gone })).isErr()).toBe(true);
  });

  test('refuses a copy that names commits or branches it does not hold', async () => {
    const { cwd, remote } = await setup();
    const head = git(cwd, 'rev-parse', 'HEAD');
    const forge = (manifest: Record<string, unknown>) => {
      const commit = git(
        cwd,
        'commit-tree',
        'HEAD^{tree}',
        '-p',
        head,
        '-m',
        JSON.stringify(manifest),
      );
      git(cwd, 'push', '--quiet', 'origin', `+${commit}:refs/funny/backup/t1`);
    };
    const valid = { version: 1, head, branch: 'main', index: head, branches: [] };
    for (const manifest of [
      { ...valid, head: 'a'.repeat(40) },
      { ...valid, branch: '--force' },
      { ...valid, branches: [{ name: '../../config', tip: head }] },
      { nonsense: true },
    ]) {
      forge(manifest);
      expect((await restoreSandboxBackup({ threadId: 't1', cwd, remote })).isErr()).toBe(true);
    }
    for (const threadId of ['../x', 'a b', '']) {
      expect((await pushSandboxBackup({ threadId, cwd, remote })).isErr()).toBe(true);
    }
  });
});
