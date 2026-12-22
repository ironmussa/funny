import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getGitWriteGeneration } from '@funny/core/git';

import {
  captureGitCheckpoint,
  copyGitCheckpoint,
  pruneGitCheckpoints,
  removeThreadCheckpoints,
  restoreGitCheckpoint,
  SNAPSHOT_MAX_UNTRACKED_BYTES,
  snapshotWorktreeTrees,
  type SnapshotTimer,
} from '../../services/git-checkpoints.js';

const repos: string[] = [];

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

async function createRepo(): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), 'funny-checkpoints-test-'));
  repos.push(cwd);
  git(cwd, 'init');
  // Git for Windows turns core.autocrlf on system-wide; these files are compared byte for byte.
  git(cwd, 'config', 'core.autocrlf', 'false');
  git(cwd, 'config', 'user.name', 'Funny Tests');
  git(cwd, 'config', 'user.email', 'tests@example.com');
  await writeFile(join(cwd, 'tracked.txt'), 'initial\n');
  git(cwd, 'add', 'tracked.txt');
  git(cwd, 'commit', '-m', 'initial');
  return cwd;
}

afterEach(async () => {
  await Promise.all(repos.splice(0).map((cwd) => rm(cwd, { recursive: true, force: true })));
});

describe('Git checkpoints', () => {
  test('restores the pre-turn worktree while preserving its original index state', async () => {
    const cwd = await createRepo();
    await writeFile(join(cwd, 'tracked.txt'), 'before turn\n');
    await writeFile(join(cwd, 'untracked-before.txt'), 'keep me\n');
    await writeFile(join(cwd, 'staged-before.txt'), 'staged\n');
    git(cwd, 'add', 'staged-before.txt');

    await captureGitCheckpoint({ threadId: 'thread_1', messageId: 'message_1', cwd });

    await writeFile(join(cwd, 'tracked.txt'), 'after turn\n');
    await writeFile(join(cwd, 'untracked-before.txt'), 'changed after turn\n');
    await writeFile(join(cwd, 'untracked-after.txt'), 'remove me\n');
    git(cwd, 'add', 'tracked.txt');

    const result = await restoreGitCheckpoint({
      threadId: 'thread_1',
      messageId: 'message_1',
      cwd,
    });

    expect(result.canRewind).toBe(true);
    await expect(readFile(join(cwd, 'tracked.txt'), 'utf8')).resolves.toBe('before turn\n');
    await expect(readFile(join(cwd, 'untracked-before.txt'), 'utf8')).resolves.toBe('keep me\n');
    await expect(readFile(join(cwd, 'untracked-after.txt'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(git(cwd, 'diff', '--cached', '--name-only')).toBe('staged-before.txt\n');
  });

  test('reports an unavailable checkpoint without changing files', async () => {
    const cwd = await createRepo();
    await writeFile(join(cwd, 'tracked.txt'), 'unchanged\n');

    const result = await restoreGitCheckpoint({
      threadId: 'thread_1',
      messageId: 'missing',
      cwd,
    });

    expect(result).toMatchObject({ canRewind: false, filesChanged: [] });
    await expect(readFile(join(cwd, 'tracked.txt'), 'utf8')).resolves.toBe('unchanged\n');
  });

  test('copies a checkpoint to another thread message', async () => {
    const cwd = await createRepo();
    await captureGitCheckpoint({ threadId: 'thread_1', messageId: 'message_1', cwd });
    await writeFile(join(cwd, 'tracked.txt'), 'changed\n');

    const copied = await copyGitCheckpoint({
      cwd,
      from: { threadId: 'thread_1', messageId: 'message_1' },
      to: { threadId: 'fork_1', messageId: 'message_9' },
    });
    const result = await restoreGitCheckpoint({
      threadId: 'fork_1',
      messageId: 'message_9',
      cwd,
    });

    expect(copied).toBe(true);
    expect(result.canRewind).toBe(true);
    expect(await readFile(join(cwd, 'tracked.txt'), 'utf8')).toBe('initial\n');
  });

  test('does not copy a checkpoint that does not exist', async () => {
    const cwd = await createRepo();

    const copied = await copyGitCheckpoint({
      cwd,
      from: { threadId: 'thread_1', messageId: 'missing' },
      to: { threadId: 'fork_1', messageId: 'message_9' },
    });

    expect(copied).toBe(false);
  });
});

describe('dated checkpoints (track-pipeline-runs)', () => {
  const ref = (thread: string, message: string, kind: string) =>
    `refs/funny/codex-checkpoints/${thread}/${message}/${kind}`;
  const refs = (cwd: string) =>
    git(cwd, 'for-each-ref', '--format=%(refname)', 'refs/funny/codex-checkpoints').trim();

  test('a new checkpoint is a dated commit and still restores', async () => {
    const cwd = await createRepo();
    await writeFile(join(cwd, 'tracked.txt'), 'before\n');
    await captureGitCheckpoint({ threadId: 't1', messageId: 'm1', cwd });
    expect(git(cwd, 'cat-file', '-t', ref('t1', 'm1', 'worktree')).trim()).toBe('commit');

    await writeFile(join(cwd, 'tracked.txt'), 'after\n');
    const restored = await restoreGitCheckpoint({ threadId: 't1', messageId: 'm1', cwd });
    expect(restored.canRewind).toBe(true);
    expect(await readFile(join(cwd, 'tracked.txt'), 'utf8')).toBe('before\n');
  });

  test('a legacy checkpoint (a bare tree) still restores and is kept by the age prune', async () => {
    const cwd = await createRepo();
    await writeFile(join(cwd, 'tracked.txt'), 'legacy\n');
    git(cwd, 'add', '-A');
    const tree = git(cwd, 'write-tree').trim();
    git(cwd, 'update-ref', ref('t0', 'm0', 'worktree'), tree);
    git(cwd, 'update-ref', ref('t0', 'm0', 'index'), tree);
    await writeFile(join(cwd, 'tracked.txt'), 'later\n');

    const restored = await restoreGitCheckpoint({ threadId: 't0', messageId: 'm0', cwd });
    expect(restored.canRewind).toBe(true);
    expect(await readFile(join(cwd, 'tracked.txt'), 'utf8')).toBe('legacy\n');

    const in31Days = () => Date.now() + 31 * 24 * 60 * 60_000;
    expect(await pruneGitCheckpoints(cwd, undefined, in31Days)).toBe(0);
    expect(refs(cwd)).toContain(ref('t0', 'm0', 'worktree'));
  });

  test('a checkpoint older than 30 days is pruned with its index ref; a recent one stays', async () => {
    const cwd = await createRepo();
    await captureGitCheckpoint({ threadId: 't1', messageId: 'm1', cwd });
    expect(await pruneGitCheckpoints(cwd)).toBe(0);

    const in31Days = () => Date.now() + 31 * 24 * 60 * 60_000;
    expect(await pruneGitCheckpoints(cwd, undefined, in31Days)).toBe(1);
    expect(refs(cwd)).toBe('');
  });

  test("removing a thread's checkpoints leaves the other threads' alone", async () => {
    const cwd = await createRepo();
    await captureGitCheckpoint({ threadId: 't1', messageId: 'm1', cwd });
    await captureGitCheckpoint({ threadId: 't1', messageId: 'm2', cwd });
    await captureGitCheckpoint({ threadId: 't2', messageId: 'm1', cwd });

    expect(await removeThreadCheckpoints(cwd, 't1')).toBe(4);
    expect(refs(cwd).split('\n')).toEqual([ref('t2', 'm1', 'index'), ref('t2', 'm1', 'worktree')]);
  });
});

describe('what a checkpoint leaves out', () => {
  const ref = (kind: string) => `refs/funny/codex-checkpoints/t1/m1/${kind}`;
  const checkpointPaths = (cwd: string) =>
    git(cwd, 'ls-tree', '-r', '--name-only', ref('worktree')).trim().split('\n');
  const rewind = async (cwd: string) => {
    const result = await restoreGitCheckpoint({ threadId: 't1', messageId: 'm1', cwd });
    expect(result.canRewind).toBe(true);
  };

  test('untracked build output is not captured, and a rewind keeps it', async () => {
    const cwd = await createRepo();
    await mkdir(join(cwd, 'src-tauri/target/debug'), { recursive: true });
    await writeFile(join(cwd, 'src-tauri/target/debug/app'), 'binary v1');
    await writeFile(join(cwd, 'notes.txt'), 'small untracked\n');

    await captureGitCheckpoint({ threadId: 't1', messageId: 'm1', cwd });
    expect(checkpointPaths(cwd)).toEqual(['notes.txt', 'tracked.txt']);

    await writeFile(join(cwd, 'src-tauri/target/debug/app'), 'binary v2');
    await writeFile(join(cwd, 'created-after.txt'), 'remove me\n');
    await rewind(cwd);

    expect(await readFile(join(cwd, 'src-tauri/target/debug/app'), 'utf8')).toBe('binary v2');
    await expect(readFile(join(cwd, 'created-after.txt'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(await readFile(join(cwd, 'notes.txt'), 'utf8')).toBe('small untracked\n');
  });

  test('an oversize untracked file is not captured, and a rewind keeps it', async () => {
    const cwd = await createRepo();
    const big = Buffer.alloc(SNAPSHOT_MAX_UNTRACKED_BYTES + 1, 1);
    await writeFile(join(cwd, 'dump [1]*.bin'), big);

    await captureGitCheckpoint({ threadId: 't1', messageId: 'm1', cwd });
    expect(checkpointPaths(cwd)).toEqual(['tracked.txt']);

    await rewind(cwd);
    expect(await readFile(join(cwd, 'dump [1]*.bin')).then((b) => b.length)).toBe(big.length);
  });

  test('a tracked file over the size limit is still captured', async () => {
    const cwd = await createRepo();
    await writeFile(join(cwd, 'tracked.txt'), Buffer.alloc(SNAPSHOT_MAX_UNTRACKED_BYTES + 1, 2));

    await captureGitCheckpoint({ threadId: 't1', messageId: 'm1', cwd });
    await writeFile(join(cwd, 'tracked.txt'), 'after\n');
    await rewind(cwd);

    expect((await readFile(join(cwd, 'tracked.txt'))).length).toBe(
      SNAPSHOT_MAX_UNTRACKED_BYTES + 1,
    );
  });

  test('checkpointExclude in .funny.json and the user global ignore file are honoured', async () => {
    const cwd = await createRepo();
    await writeFile(join(cwd, '.funny.json'), JSON.stringify({ checkpointExclude: ['*.sqlite'] }));
    const globalIgnore = join(cwd, '.git', 'global-ignore');
    await writeFile(globalIgnore, 'personal.env\n');
    git(cwd, 'config', 'core.excludesFile', globalIgnore);
    await writeFile(join(cwd, 'data.sqlite'), 'db v1');
    await writeFile(join(cwd, 'personal.env'), 'secret');

    await captureGitCheckpoint({ threadId: 't1', messageId: 'm1', cwd });
    expect(checkpointPaths(cwd)).toEqual(['.funny.json', 'tracked.txt']);

    await writeFile(join(cwd, 'data.sqlite'), 'db v2');
    await rewind(cwd);
    expect(await readFile(join(cwd, 'data.sqlite'), 'utf8')).toBe('db v2');
    expect(await readFile(join(cwd, 'personal.env'), 'utf8')).toBe('secret');
  });
});

describe('a snapshot started from the real index', () => {
  const show = (cwd: string, tree: string, path: string) => git(cwd, 'show', `${tree}:${path}`);
  const paths = (cwd: string, tree: string) =>
    git(cwd, 'ls-tree', '-r', '--name-only', tree).trim().split('\n').filter(Boolean);

  /** A change git cannot see from the file's size and times. */
  async function editUnseen(cwd: string, path: string, content: string, seconds: number) {
    await writeFile(join(cwd, path), content);
    await utimes(join(cwd, path), seconds, seconds);
  }

  test('files the index knows as unchanged are not read again', async () => {
    const cwd = await createRepo();
    git(cwd, 'config', 'core.trustctime', 'false');
    const past = Math.floor(Date.now() / 1000) - 3600;
    await utimes(join(cwd, 'tracked.txt'), past, past);
    git(cwd, 'update-index', '--refresh');

    // Only a snapshot that reads the file again would find this content.
    await editUnseen(cwd, 'tracked.txt', 'INITIAL\n', past);

    const { worktreeTree } = await snapshotWorktreeTrees(cwd);
    expect(show(cwd, worktreeTree, 'tracked.txt')).toBe('initial\n');
  });

  test('a file changed in the same second the index was written is captured', async () => {
    const cwd = await createRepo();
    git(cwd, 'config', 'core.trustctime', 'false');
    const past = Math.floor(Date.now() / 1000) - 3600;
    await utimes(join(cwd, 'tracked.txt'), past, past);
    git(cwd, 'update-index', '--refresh');
    await utimes(join(cwd, '.git/index'), past, past);
    await editUnseen(cwd, 'tracked.txt', 'INITIAL\n', past);

    const { worktreeTree } = await snapshotWorktreeTrees(cwd);
    expect(show(cwd, worktreeTree, 'tracked.txt')).toBe('INITIAL\n');
  });

  test('captures staged, unstaged, deleted and untracked files and leaves the real index alone', async () => {
    const cwd = await createRepo();
    await writeFile(join(cwd, 'gone.txt'), 'gone\n');
    await writeFile(join(cwd, 'gone-staged.txt'), 'gone\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-m', 'more');
    await writeFile(join(cwd, 'tracked.txt'), 'staged\n');
    await writeFile(join(cwd, 'new-staged.txt'), 'new\n');
    git(cwd, 'add', '-A');
    git(cwd, 'rm', '-q', 'gone-staged.txt');
    await writeFile(join(cwd, 'tracked.txt'), 'edited after staging\n');
    await rm(join(cwd, 'gone.txt'));
    await writeFile(join(cwd, 'untracked.txt'), 'untracked\n');
    const index = await readFile(join(cwd, '.git/index'));

    const { worktreeTree, indexTree } = await snapshotWorktreeTrees(cwd);

    expect(paths(cwd, worktreeTree)).toEqual(['new-staged.txt', 'tracked.txt', 'untracked.txt']);
    expect(show(cwd, worktreeTree, 'tracked.txt')).toBe('edited after staging\n');
    expect(paths(cwd, indexTree)).toEqual(['gone.txt', 'new-staged.txt', 'tracked.txt']);
    expect(show(cwd, indexTree, 'tracked.txt')).toBe('staged\n');
    expect(await readFile(join(cwd, '.git/index'))).toEqual(index);
  });

  test('an ignored file added with `add -f` is captured and restored', async () => {
    const cwd = await createRepo();
    await writeFile(join(cwd, '.gitignore'), '*.env\n');
    await writeFile(join(cwd, 'forced.env'), 'v1\n');
    await writeFile(join(cwd, 'ignored.env'), 'v1\n');
    git(cwd, 'add', '-f', 'forced.env');

    await captureGitCheckpoint({ threadId: 't1', messageId: 'm1', cwd });
    await writeFile(join(cwd, 'forced.env'), 'v2\n');
    await writeFile(join(cwd, 'ignored.env'), 'v2\n');
    await restoreGitCheckpoint({ threadId: 't1', messageId: 'm1', cwd });

    expect(await readFile(join(cwd, 'forced.env'), 'utf8')).toBe('v1\n');
    expect(await readFile(join(cwd, 'ignored.env'), 'utf8')).toBe('v2\n');
  });

  test('edits hidden by assume-unchanged or skip-worktree are captured', async () => {
    const cwd = await createRepo();
    await writeFile(join(cwd, 'assumed.txt'), 'a\n');
    await writeFile(join(cwd, 'skipped.txt'), 's\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-m', 'more');
    git(cwd, 'update-index', '--assume-unchanged', 'assumed.txt');
    git(cwd, 'update-index', '--skip-worktree', 'skipped.txt');
    await writeFile(join(cwd, 'assumed.txt'), 'local a\n');
    await writeFile(join(cwd, 'skipped.txt'), 'local s\n');

    const { worktreeTree } = await snapshotWorktreeTrees(cwd);

    expect(show(cwd, worktreeTree, 'assumed.txt')).toBe('local a\n');
    expect(show(cwd, worktreeTree, 'skipped.txt')).toBe('local s\n');
    expect(git(cwd, 'ls-files', '-v')).toBe('h assumed.txt\nS skipped.txt\nH tracked.txt\n');
  });

  test('a linked sparse worktree keeps the files it leaves out', async () => {
    const cwd = await createRepo();
    await mkdir(join(cwd, 'big'));
    await writeFile(join(cwd, 'big/asset.txt'), 'asset\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-m', 'asset');
    const linked = `${cwd}-linked`;
    repos.push(linked);
    git(cwd, 'worktree', 'add', '-q', linked);
    git(linked, 'sparse-checkout', 'set', '--no-cone', '/*', '!/big/');
    await expect(readFile(join(linked, 'big/asset.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    await writeFile(join(linked, 'tracked.txt'), 'linked\n');

    const { worktreeTree } = await snapshotWorktreeTrees(linked);

    expect(paths(linked, worktreeTree)).toEqual(['big/asset.txt', 'tracked.txt']);
    expect(show(linked, worktreeTree, 'tracked.txt')).toBe('linked\n');
  });

  test('an unresolved merge is refused, as its index has no tree to go back to', async () => {
    const cwd = await createRepo();
    git(cwd, 'checkout', '-q', '-b', 'other');
    await writeFile(join(cwd, 'tracked.txt'), 'theirs\n');
    git(cwd, 'commit', '-qam', 'theirs');
    git(cwd, 'checkout', '-q', '-');
    await writeFile(join(cwd, 'tracked.txt'), 'ours\n');
    git(cwd, 'commit', '-qam', 'ours');
    expect(() => execFileSync('git', ['merge', 'other'], { cwd, stdio: 'pipe' })).toThrow();
    const unmerged = git(cwd, 'ls-files', '-u');

    await expect(snapshotWorktreeTrees(cwd)).rejects.toThrow();
    expect(git(cwd, 'ls-files', '-u')).toBe(unmerged);
  });

  test('a repository without an index or a commit is captured', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'funny-checkpoints-test-'));
    repos.push(cwd);
    git(cwd, 'init');
    await writeFile(join(cwd, 'first.txt'), 'first\n');

    const { worktreeTree, indexTree } = await snapshotWorktreeTrees(cwd);

    expect(paths(cwd, worktreeTree)).toEqual(['first.txt']);
    expect(paths(cwd, indexTree)).toEqual([]);
  });

  test('a checkpoint leaves the cached status and diff of the checkout valid', async () => {
    const cwd = await createRepo();
    await writeFile(join(cwd, 'untracked.txt'), 'new\n');
    const generation = getGitWriteGeneration(cwd);

    await captureGitCheckpoint({ threadId: 't1', messageId: 'm1', cwd });

    expect(getGitWriteGeneration(cwd)).toBe(generation);
  });

  test('notes what each step cost, also those before a failure', async () => {
    const cwd = await createRepo();
    const timer: SnapshotTimer = {};
    await snapshotWorktreeTrees(cwd, timer);
    expect(Object.keys(timer).sort()).toEqual([
      'add_ms',
      'excludes_ms',
      'flags_ms',
      'index_ms',
      'index_seed',
      'index_tree_ms',
      'worktree_tree_ms',
    ]);
    expect(timer.index_seed).toBe('copy');

    await writeFile(join(cwd, '.git/index'), 'not an index');
    const failed: SnapshotTimer = {};
    await expect(snapshotWorktreeTrees(cwd, failed)).rejects.toThrow();
    expect(Object.keys(failed)).toEqual(['index_ms', 'index_seed', 'index_tree_ms']);
  });
});
