// getGraphLog parity: the native walk (gix's DateOrder) must give what
// `git log --date-order --decorate=full` gives, entry for entry. Each case runs
// with the native module and with FUNNY_DISABLE_NATIVE_GIT=1. Skipped when the
// native module lacks getGraphLog, so it never passes as a CLI-only run.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import { getGraphLog } from '../git/log.js';
import { getNativeGit } from '../git/native.js';
import { execute, executeSync, LARGE_OUTPUT_BYTES } from '../git/process.js';

const TMP = resolve(tmpdir(), 'core-graph-log-native-' + Date.now());
const REPO = resolve(TMP, 'repo');
const WORKTREE = resolve(TMP, 'detached');
const EMPTY = resolve(TMP, 'empty');
const SNAPSHOT = resolve(TMP, 'snapshot');

/** Fixed dates make ties: several commits share one committer second. */
let clock = 1_700_000_000;
function git(cwd: string, args: string[], { tick = true } = {}): string {
  if (tick) clock += 60;
  const date = `${clock} -0300`;
  return executeSync('git', args, {
    cwd,
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  }).stdout.trim();
}

function commit(cwd: string, message: string, { tick = true } = {}): void {
  git(cwd, ['commit', '--allow-empty', '-q', '-m', message], { tick });
}

type GraphOptions = Parameters<typeof getGraphLog>[1];

async function bothPaths(cwd: string, options: GraphOptions) {
  const native = (await getGraphLog(cwd, options))._unsafeUnwrap();
  process.env.FUNNY_DISABLE_NATIVE_GIT = '1';
  try {
    const cli = (await getGraphLog(cwd, options))._unsafeUnwrap();
    return { native, cli };
  } finally {
    delete process.env.FUNNY_DISABLE_NATIVE_GIT;
  }
}

/** What the native module answers for a page of every ref, without `getGraphLog`'s CLI fallback. */
async function nativeHashes(cwd: string, limit: number, skip = 0): Promise<string[]> {
  const entries = await getNativeGit()!.getGraphLog!(cwd, {
    limit,
    skip,
    revisions: [],
    refPrefixes: ['refs/'],
    excludeRefs: ['refs/t3/*', 'refs/funny/*'],
    includeHead: true,
    worktreeHeads: true,
  });
  return entries.map((entry) => entry.hash);
}

/**
 * Copies the refs, `HEAD` and history of the repository the suite runs in to
 * `SNAPSHOT`. Other worktrees move the refs of that repository at any time, so
 * two reads of it may differ though both are right; nobody writes to the copy.
 * It is only read: its objects are borrowed while the pack is made in the copy.
 * The pack leaves out files and their folders, which a log does not read.
 */
async function snapshotThisRepository(): Promise<void> {
  const source = (...args: string[]) => executeSync('git', args).stdout.trim();
  const sourcePath = (name: string) =>
    source('rev-parse', '--path-format=absolute', '--git-path', name);

  mkdirSync(SNAPSHOT, { recursive: true });
  git(SNAPSHOT, ['init', '-q', '-b', 'master']);
  // A clone can have thousands of refs; flushing each to disk takes many seconds.
  git(SNAPSHOT, ['config', 'core.fsync', 'none']);
  // CI's checkout is shallow: its oldest commits name parents it does not have.
  const shallow = sourcePath('shallow');
  if (existsSync(shallow)) copyFileSync(shallow, resolve(SNAPSHOT, '.git/shallow'));

  const head = source('rev-parse', 'HEAD');
  const headBranch = executeSync('git', ['symbolic-ref', '-q', 'HEAD'], { reject: false });
  const refs = source('for-each-ref', '--format=%(objectname) %(refname) %(symref)')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [id, name, target] = line.split(' ');
      return { id, name, target };
    });

  const write = (args: string[], lines: string[], env?: Record<string, string>) =>
    execute('git', args, {
      cwd: SNAPSHOT,
      env,
      stdin: lines.map((line) => `${line}\n`).join(''),
      maxOutputBytes: LARGE_OUTPUT_BYTES,
    });
  const borrowed = { GIT_ALTERNATE_OBJECT_DIRECTORIES: sourcePath('objects') };
  const tips = [head, ...refs.map((ref) => ref.id)];
  const reachable = await write(
    ['rev-list', '--objects', '--no-object-names', '--filter=tree:0', '--stdin'],
    tips,
    borrowed,
  );
  const pack = resolve(SNAPSHOT, '.git/objects/pack/pack');
  // The tips again: the filter drops the ones that are a tree (funny's checkpoints).
  const objects = [...tips, ...reachable.stdout.trim().split('\n')];
  await write(['pack-objects', '-q', pack], objects, borrowed);

  const direct = refs.filter((ref) => !ref.target);
  await write(
    ['update-ref', '--stdin'],
    direct.map((ref) => `create ${ref.name} ${ref.id}`),
  );
  git(SNAPSHOT, ['pack-refs', '--all']);
  for (const { name, target } of refs) {
    if (target) git(SNAPSHOT, ['symbolic-ref', name, target]);
  }
  const branch = headBranch.stdout.trim();
  if (branch) git(SNAPSHOT, ['symbolic-ref', 'HEAD', branch]);
  else git(SNAPSHOT, ['update-ref', '--no-deref', 'HEAD', head]);
}

const available = getNativeGit()?.getGraphLog !== undefined;

beforeAll(() => {
  mkdirSync(REPO, { recursive: true });
  git(REPO, ['init', '-q', '-b', 'master']);
  git(REPO, ['config', 'user.email', 'test@test.com']);
  git(REPO, ['config', 'user.name', 'Test']);
  commit(REPO, 'root');
  commit(REPO, 'second');
  git(REPO, ['tag', '-a', 'v1', '-m', 'annotated']);
  git(REPO, ['checkout', '-q', '-b', 'feature']);
  commit(REPO, 'feature one');
  // Same second as the next master commit: the order of a tie.
  commit(REPO, 'feature two', { tick: false });
  git(REPO, ['checkout', '-q', 'master']);
  commit(REPO, 'master three', { tick: false });
  commit(REPO, 'multi\nline subject\n\nand a body\n\nwith two paragraphs');
  git(REPO, ['merge', '-q', '--no-ff', '-m', 'merge feature', 'feature']);
  git(REPO, ['tag', 'light']);
  git(REPO, ['branch', 'zeta', 'HEAD~1']);
  git(REPO, ['branch', 'alpha', 'HEAD~1']);
  git(REPO, ['update-ref', 'refs/remotes/origin/master', 'HEAD~1']);
  git(REPO, ['update-ref', 'refs/remotes/origin/feature', 'feature']);
  git(REPO, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/master']);
  git(REPO, ['update-ref', 'refs/remotes/upstream/master', 'HEAD~2']);
  git(REPO, ['update-ref', 'refs/funny/snapshot', 'HEAD~3']);
  git(REPO, ['update-ref', 'refs/custom/thing', 'HEAD~3']);
  writeFileSync(resolve(REPO, 'wip.txt'), 'wip');
  git(REPO, ['add', 'wip.txt']);
  git(REPO, ['stash', '-q']);
  git(REPO, ['notes', 'add', '-m', 'a note', 'HEAD']);
  git(REPO, ['worktree', 'add', '-q', '--detach', WORKTREE, 'v1']);
  commit(WORKTREE, 'only on a detached worktree');

  mkdirSync(EMPTY, { recursive: true });
  git(EMPTY, ['init', '-q', '-b', 'master']);
});

afterAll(() => rmSync(TMP, { recursive: true, force: true }));

describe.skipIf(!available)('getGraphLog native parity', () => {
  const cases: Array<[string, GraphOptions]> = [
    ['HEAD only', {}],
    ['every ref', { all: true }],
    ['every ref but excluded ones', { all: true, excludeRefs: ['refs/heads/feature'] }],
    ['local refs only', { all: true, refs: { local: true, remotes: [] } }],
    ['one remote', { all: true, refs: { local: false, remotes: ['upstream'] } }],
    ['every remote', { all: true, refs: { local: false, remotes: 'all' } }],
    ['nothing selected walks HEAD', { all: true, refs: { local: false, remotes: [] } }],
    ['a focus with an exclusion', { revisions: ['refs/heads/feature', '^master~3'] }],
    ['the first page', { all: true, limit: 3 }],
    ['a later page', { all: true, limit: 3, skip: 3 }],
  ];

  for (const [name, options] of cases) {
    test(name, async () => {
      const { native, cli } = await bothPaths(REPO, options);
      expect(cli.length).toBeGreaterThan(0);
      expect(native).toEqual(cli);
    });
  }

  test('the native module answers by itself (no silent CLI fallback)', async () => {
    const { cli } = await bothPaths(REPO, { all: true });
    expect(await nativeHashes(REPO, 50)).toEqual(cli.map((entry) => entry.hash));
  });

  test('a past-the-end page is empty on both', async () => {
    const { native, cli } = await bothPaths(REPO, { all: true, skip: 100 });
    expect(native).toEqual([]);
    expect(cli).toEqual([]);
  });

  test('a repository without commits is empty', async () => {
    for (const options of [{}, { all: true }] as GraphOptions[]) {
      const { native, cli } = await bothPaths(EMPTY, options);
      expect(native).toEqual([]);
      expect(cli).toEqual([]);
    }
  });

  test('this repository: two pages of every ref', async () => {
    await snapshotThisRepository();
    for (const skip of [0, 150]) {
      const { native, cli } = await bothPaths(SNAPSHOT, { all: true, limit: 150, skip });
      // The second page is empty in a shallow checkout; the first never is.
      if (skip === 0) expect(cli.length).toBeGreaterThan(0);
      expect(native).toEqual(cli);
      expect(await nativeHashes(SNAPSHOT, 150, skip)).toEqual(cli.map((entry) => entry.hash));
    }
  });
});
