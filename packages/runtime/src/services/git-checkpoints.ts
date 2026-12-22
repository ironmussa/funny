/**
 * funny-native Git checkpoints backing code rewind for every provider.
 *
 * Before each agent turn we snapshot the worktree into private Git refs keyed
 * by thread and user-message id, so rewind never depends on a provider SDK's
 * own checkpoint store.  The snapshot has two trees: the full working tree (which
 * includes untracked, non-ignored files) and the original index, so restore
 * does not turn every local change into a staged change.
 */

import { copyFile, lstat, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { gitRead, gitWrite } from '@funny/core/git';
import { errorMessage } from '@funny/shared/errors';
import { funnyProjectConfigSchema } from '@funny/shared/funny-config-schema';
import { parseStoredJson } from '@funny/shared/json-validation';

import { startSpan } from '../lib/telemetry.js';

// Kept under the original Codex-only name so checkpoints captured before
// rewind became provider-agnostic stay restorable.
const CHECKPOINT_REF_PREFIX = 'refs/funny/codex-checkpoints';
const CHECKPOINT_KINDS = ['worktree', 'index'] as const;

export interface GitCheckpointRestoreResult {
  canRewind: boolean;
  filesChanged: string[];
  error?: string;
}

function checkpointRef(
  threadId: string,
  messageId: string,
  kind: (typeof CHECKPOINT_KINDS)[number],
): string {
  // Thread/message IDs originate in our database, but validate them before
  // incorporating them into a Git ref so this helper remains safe at its API
  // boundary as well.
  if (!/^[A-Za-z0-9_-]+$/.test(threadId) || !/^[A-Za-z0-9_-]+$/.test(messageId)) {
    throw new Error('Invalid thread or message ID for Git checkpoint');
  }
  return `${CHECKPOINT_REF_PREFIX}/${threadId}/${messageId}/${kind}`;
}

async function runGit(args: string[], cwd: string, env?: Record<string, string>): Promise<string> {
  const result = await gitWrite(args, { cwd, env, reject: false });
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.trim() || `git ${args.join(' ')} failed`);
  }
  return result.stdout.trim();
}

/**
 * Run git for a snapshot, which changes neither the working tree nor the real
 * index: objects, funny's private refs and a temporary index are all it writes.
 * As a `gitWrite` each call would drop the checkout's cached status and diff,
 * so every turn made the next reads scan the working tree again.
 */
async function snapshotGit(
  args: string[],
  cwd: string,
  env?: Record<string, string>,
  stdin?: string,
): Promise<string> {
  const result = await gitRead(args, { cwd, env, stdin, reject: false });
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.trim() || `git ${args[0]} failed`);
  }
  return result.stdout.trim();
}

/** The two trees of a snapshot: the full working tree and the real index. */
export interface WorktreeSnapshotTrees {
  worktreeTree: string;
  indexTree: string;
}

/**
 * Untracked build output and dependency folders kept out of snapshots. They
 * are regenerated, and caught in a snapshot they fill the repository's object
 * store (every checkpoint is a set of objects in the shared `.git`). A project
 * adds patterns with `checkpointExclude` in `.funny.json`.
 */
const DEFAULT_SNAPSHOT_EXCLUDES = [
  'node_modules/',
  'target/',
  'dist/',
  'build/',
  'out/',
  'coverage/',
  '.next/',
  '.nuxt/',
  '.turbo/',
  '.cache/',
  '.fallow/',
  '.venv/',
  '__pycache__/',
  '*.log',
];

/** Untracked files larger than this stay out of snapshots. */
export const SNAPSHOT_MAX_UNTRACKED_BYTES = 5 * 1024 * 1024;

/** The checkout's root, or an error when `cwd` is not a git worktree. */
async function worktreeRoot(cwd: string): Promise<string> {
  const top = await gitRead(['rev-parse', '--show-toplevel'], { cwd, reject: false });
  if (top.exitCode !== 0 || !top.stdout.trim()) throw new Error('Rewind requires a Git worktree');
  return top.stdout.trim();
}

/** The user's own global ignore file, which `core.excludesFile` would otherwise replace. */
async function userExcludes(cwd: string): Promise<string> {
  const configured = await gitRead(['config', '--path', '--get', 'core.excludesFile'], {
    cwd,
    reject: false,
  });
  const path =
    configured.stdout.trim() ||
    join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'git', 'ignore');
  return readFile(path, 'utf8').catch(() => '');
}

async function projectExcludes(root: string): Promise<string[]> {
  const configPath = join(root, '.funny.json');
  const raw = await readFile(configPath, 'utf8').catch(() => null);
  if (raw === null) return [];
  const parsed = parseStoredJson(funnyProjectConfigSchema, raw, configPath);
  return parsed.ok ? (parsed.value.checkpointExclude ?? []) : [];
}

/** A gitignore pattern that matches exactly one path from the root. */
function literalPattern(path: string): string {
  return `/${path.replace(/[\\*?[\]]/g, '\\$&').replace(/ $/, '\\ ')}`;
}

/**
 * The git options that keep excluded and oversize untracked files out of a
 * snapshot, and out of rewind's `clean`. Git reads extra ignore rules from one
 * `core.excludesFile`, so it holds the user's own global ignores, the default
 * and project patterns, then each oversize untracked file as a literal path.
 * Untracked means not in the index git is given (`env`).
 */
async function snapshotExcludeArgs(
  cwd: string,
  tempDir: string,
  env?: Record<string, string>,
): Promise<string[]> {
  const root = await worktreeRoot(cwd);
  const excludesFile = join(tempDir, 'exclude');
  const patterns = [
    await userExcludes(cwd),
    ...DEFAULT_SNAPSHOT_EXCLUDES,
    ...(await projectExcludes(root)),
  ];
  await writeFile(excludesFile, `${patterns.join('\n')}\n`);
  const args = ['-c', `core.excludesFile=${excludesFile}`];

  const untracked = await snapshotGit(
    [...args, 'ls-files', '-z', '--others', '--exclude-standard', '--full-name', '--', ':/'],
    cwd,
    env,
  );
  const oversize: string[] = [];
  for (const path of untracked.split('\0').filter(Boolean)) {
    if (path.includes('\n')) continue;
    const stats = await lstat(join(root, path)).catch(() => null);
    if (stats?.isFile() && stats.size > SNAPSHOT_MAX_UNTRACKED_BYTES) oversize.push(path);
  }
  if (oversize.length > 0) {
    await writeFile(excludesFile, `${[...patterns, ...oversize.map(literalPattern)].join('\n')}\n`);
  }
  return args;
}

/** What a snapshot cost, filled in as it goes: `<step>_ms` and what its index started from. */
export type SnapshotTimer = Record<string, string | number>;

/** Run one step of a snapshot and note how long it took, also when it fails. */
async function timed<T>(timer: SnapshotTimer, step: string, run: () => Promise<T>): Promise<T> {
  const start = performance.now();
  try {
    return await run();
  } finally {
    timer[`${step}_ms`] = Math.round(performance.now() - start);
  }
}

/** What a snapshot's temporary index started from. */
type SnapshotIndexSeed = 'copy' | 'head' | 'empty';

/**
 * Start the temporary index as a copy of the checkout's real one. The index
 * holds each file's size and times beside its hash, so `git add -A` then reads
 * only the files that changed; an index made from HEAD has no such data and
 * makes git read the whole repository again. Without a real index (a new
 * repository) it starts from HEAD, or empty when there is no commit.
 */
async function seedSnapshotIndex(
  cwd: string,
  alternateIndex: string,
  alternateEnv: Record<string, string>,
): Promise<SnapshotIndexSeed> {
  // `--git-path` answers for a linked worktree too, relative to `cwd`.
  const realIndex = resolve(cwd, await snapshotGit(['rev-parse', '--git-path', 'index'], cwd));
  if (await copyIndex(realIndex, alternateIndex)) return 'copy';
  const options = { cwd, env: alternateEnv, reject: false };
  const fromHead = await gitRead(['read-tree', 'HEAD'], options);
  if (fromHead.exitCode === 0) return 'head';
  await snapshotGit(['read-tree', '--empty'], cwd, alternateEnv);
  return 'empty';
}

/**
 * Copy an index with its modification time, or answer false when there is
 * none. Git compares that time with each entry's to notice a file changed
 * right after the index was written ("racy git"): a copy dated now would hide
 * such a change. The time is read before the copy and cut to the second, so it
 * can only be too old, which costs git a second look at a few files.
 */
async function copyIndex(from: string, to: string): Promise<boolean> {
  try {
    const seconds = Math.floor((await stat(from)).mtimeMs / 1000);
    await copyFile(from, to);
    await utimes(to, seconds, seconds);
    return true;
  } catch (err) {
    if (err instanceof Error && 'code' in err && err.code === 'ENOENT') return false;
    throw err;
  }
}

/**
 * Clear the flags that make git ignore a file's changes, in the temporary
 * index only. A file marked `assume-unchanged`, or `skip-worktree` while it is
 * on disk, may hold edits: left as marked, the snapshot would hold the
 * committed version and a rewind would write it over them. A `skip-worktree`
 * file that is not on disk (a sparse checkout) keeps its flag, or it would
 * count as deleted.
 */
async function trackHiddenFiles(cwd: string, env: Record<string, string>): Promise<void> {
  // `-v` tags: `S` is skip-worktree, a lower-case letter is assume-unchanged.
  const listed = await snapshotGit(['ls-files', '-v', '-z', '--full-name', '--', ':/'], cwd, env);
  const hidden = listed.split('\0').filter((line) => /^[a-zS] /.test(line));
  if (hidden.length === 0) return;

  const root = await worktreeRoot(cwd);
  const assumed = hidden.filter((line) => /^[a-z]/.test(line)).map((line) => line.slice(2));
  const skipped: string[] = [];
  for (const line of hidden.filter((entry) => /^s/i.test(entry))) {
    const path = line.slice(2);
    if (await lstat(join(root, path)).catch(() => null)) skipped.push(path);
  }
  for (const [flag, paths] of [
    ['--no-assume-unchanged', assumed],
    ['--no-skip-worktree', skipped],
  ] as const) {
    if (paths.length === 0) continue;
    await snapshotGit(['update-index', flag, '-z', '--stdin'], root, env, `${paths.join('\0')}\0`);
  }
}

/**
 * Write the Git-visible state of `cwd` as two trees, without changing the
 * working tree or the real index. Untracked files matching
 * `DEFAULT_SNAPSHOT_EXCLUDES` or the project's `checkpointExclude`, and those
 * over `SNAPSHOT_MAX_UNTRACKED_BYTES`, are left out. Shared by rewind
 * checkpoints and undo snapshots (`git-undo.ts`). Throws when `cwd` is not a
 * git worktree.
 */
export async function snapshotWorktreeTrees(
  cwd: string,
  timer: SnapshotTimer = {},
): Promise<WorktreeSnapshotTrees> {
  const repoCheck = await gitRead(['rev-parse', '--is-inside-work-tree'], { cwd, reject: false });
  if (repoCheck.exitCode !== 0 || repoCheck.stdout.trim() !== 'true') {
    throw new Error('Rewind requires a Git worktree');
  }

  const tempDir = await mkdtemp(join(tmpdir(), 'funny-checkpoint-'));
  const alternateIndex = join(tempDir, 'index');
  const alternateEnv = { GIT_INDEX_FILE: alternateIndex };
  try {
    // Build a temporary index from the working tree. This captures staged,
    // unstaged, deleted, and untracked (but intentionally not ignored or
    // excluded) files without mutating the user's real index.
    timer.index_seed = await timed(timer, 'index', () =>
      seedSnapshotIndex(cwd, alternateIndex, alternateEnv),
    );
    // Before the working tree goes in: until then the copy is the real index,
    // which is never locked nor rewritten this way.
    const indexTree = await timed(timer, 'index_tree', () =>
      snapshotGit(['write-tree'], cwd, timer.index_seed === 'copy' ? alternateEnv : undefined),
    );
    if (timer.index_seed === 'copy') {
      await timed(timer, 'flags', () => trackHiddenFiles(cwd, alternateEnv));
    }
    const excludeArgs = await timed(timer, 'excludes', () =>
      snapshotExcludeArgs(cwd, tempDir, alternateEnv),
    );
    await timed(timer, 'add', () =>
      snapshotGit([...excludeArgs, 'add', '-A', '--', '.'], cwd, alternateEnv),
    );
    const worktreeTree = await timed(timer, 'worktree_tree', () =>
      snapshotGit(['write-tree'], cwd, alternateEnv),
    );
    return { worktreeTree, indexTree };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

/**
 * Put `trees` back in `cwd` without moving HEAD: the working tree as it was
 * (files created since are removed; ignored files, and the untracked files a
 * snapshot leaves out, are kept) and the index as it was. Throws on a git
 * failure.
 */
export async function restoreWorktreeTrees(
  cwd: string,
  { worktreeTree, indexTree }: WorktreeSnapshotTrees,
): Promise<void> {
  // Make snapshot files tracked in the real index, then force-check them
  // out. `read-tree -u` intentionally protects an untracked file from an
  // overwrite, but an untracked file may itself be part of our snapshot.
  // `checkout-index -f` is safe here because its source is the snapshot
  // we are explicitly restoring. `clean` can then remove files created
  // after the snapshot without deleting snapshot untracked files, nor the
  // ones a snapshot never holds (same exclusions as `snapshotWorktreeTrees`).
  // Finally restore the original index tree so staging is exactly as it was
  // when the snapshot was taken.
  await runGit(['read-tree', '--reset', worktreeTree], cwd);
  await runGit(['checkout-index', '--all', '--force'], cwd);
  const tempDir = await mkdtemp(join(tmpdir(), 'funny-checkpoint-'));
  try {
    const excludeArgs = await snapshotExcludeArgs(cwd, tempDir);
    await runGit([...excludeArgs, 'clean', '-fd', '--', '.'], cwd);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
  await runGit(['read-tree', '--reset', indexTree], cwd);
}

/**
 * The commit identity of funny's private snapshot commits (checkpoints, undo
 * snapshots): they are never pushed, so it need not be the user's.
 */
export const SNAPSHOT_IDENTITY = {
  GIT_AUTHOR_NAME: 'funny',
  GIT_AUTHOR_EMAIL: 'funny@localhost',
  GIT_COMMITTER_NAME: 'funny',
  GIT_COMMITTER_EMAIL: 'funny@localhost',
};

/** How long a checkpoint is kept (track-pipeline-runs, design D3). */
const CHECKPOINT_MAX_AGE_MS = 30 * 24 * 60 * 60_000;

/**
 * Capture the exact Git-visible state immediately before an agent turn. The
 * working tree is wrapped in a commit so the checkpoint has a date; restore
 * reads it the same as a bare tree. Checkpoints older than 30 days are pruned
 * afterwards (best effort).
 */
export async function captureGitCheckpoint(params: {
  threadId: string;
  messageId: string;
  cwd: string;
}): Promise<void> {
  const { threadId, messageId, cwd } = params;
  const span = startSpan('git.checkpoint', { attributes: { threadId } });
  const timer: SnapshotTimer = {};
  try {
    const { worktreeTree, indexTree } = await snapshotWorktreeTrees(cwd, timer);
    await timed(timer, 'refs', async () => {
      const commit = await snapshotGit(
        ['commit-tree', worktreeTree, '-m', `funny checkpoint ${threadId} ${messageId}`],
        cwd,
        SNAPSHOT_IDENTITY,
      );
      await snapshotGit(
        ['update-ref', checkpointRef(threadId, messageId, 'worktree'), commit],
        cwd,
      );
      await snapshotGit(
        ['update-ref', checkpointRef(threadId, messageId, 'index'), indexTree],
        cwd,
      );
    });
    timer.pruned = await timed(timer, 'prune', () => pruneGitCheckpoints(cwd).catch(() => 0));
    Object.assign(span.attributes, timer);
    span.end('ok');
  } catch (err) {
    Object.assign(span.attributes, timer);
    span.end('error', errorMessage(err));
    throw err;
  }
}

/**
 * Remove checkpoints older than `maxAgeMs`. Only dated ones (a commit at the
 * `worktree` ref) can be aged; those saved before checkpoints had a date are
 * kept until their thread's workspace is cleaned up. Resolves to how many
 * checkpoints it removed.
 */
export function pruneGitCheckpoints(
  cwd: string,
  maxAgeMs = CHECKPOINT_MAX_AGE_MS,
  now: () => number = Date.now,
): Promise<number> {
  return pruneDatedRefs({
    cwd,
    prefix: CHECKPOINT_REF_PREFIX,
    cutoffMs: now() - maxAgeMs,
    // Each checkpoint is dated by its `worktree` commit; its `index` tree goes with it.
    siblingOf: (name) =>
      name.endsWith('/worktree') ? name.replace(/\/worktree$/, '/index') : null,
  });
}

/**
 * Remove the commit refs under `prefix` dated before `cutoffMs`, each with the
 * undated sibling ref `siblingOf` names. A ref `siblingOf` answers null for is
 * not a dated anchor and is skipped (a sibling, or a ref saved before refs had
 * a date). Shared by rewind checkpoints and undo snapshots (`git-undo.ts`).
 * Resolves to how many anchors it removed.
 */
export async function pruneDatedRefs(params: {
  cwd: string;
  prefix: string;
  cutoffMs: number;
  siblingOf: (name: string) => string | null;
}): Promise<number> {
  const { cwd, prefix, siblingOf } = params;
  const listed = await snapshotGit(
    ['for-each-ref', prefix, '--format=%(refname) %(objecttype) %(committerdate:unix)'],
    cwd,
  );
  const cutoff = params.cutoffMs / 1000;
  let removed = 0;
  for (const line of listed.split('\n').filter(Boolean)) {
    const [name, type, date] = line.split(' ');
    const sibling = name ? siblingOf(name) : null;
    if (!name || !sibling || type !== 'commit' || Number(date) >= cutoff) continue;
    await snapshotGit(['update-ref', '-d', name], cwd);
    await gitRead(['update-ref', '-d', sibling], { cwd, reject: false });
    removed++;
  }
  return removed;
}

/** Remove every checkpoint of a thread (its workspace is being cleaned up). */
export async function removeThreadCheckpoints(cwd: string, threadId: string): Promise<number> {
  if (!/^[A-Za-z0-9_-]+$/.test(threadId)) throw new Error('Invalid thread ID for Git checkpoint');
  const listed = await runGit(
    ['for-each-ref', `${CHECKPOINT_REF_PREFIX}/${threadId}/`, '--format=%(refname)'],
    cwd,
  );
  const refs = listed.split('\n').filter(Boolean);
  for (const ref of refs) await runGit(['update-ref', '-d', ref], cwd);
  return refs.length;
}

/** Restore a checkpoint without moving the branch HEAD. */
export async function restoreGitCheckpoint(params: {
  threadId: string;
  messageId: string;
  cwd: string;
}): Promise<GitCheckpointRestoreResult> {
  const { threadId, messageId, cwd } = params;
  let worktreeTree: string;
  let indexTree: string;
  try {
    worktreeTree = await runGit(
      ['rev-parse', '--verify', checkpointRef(threadId, messageId, 'worktree')],
      cwd,
    );
    indexTree = await runGit(
      ['rev-parse', '--verify', checkpointRef(threadId, messageId, 'index')],
      cwd,
    );
  } catch {
    return {
      canRewind: false,
      filesChanged: [],
      error: 'No Git checkpoint exists for this message. Checkpoints are available from new turns.',
    };
  }

  try {
    await restoreWorktreeTrees(cwd, { worktreeTree, indexTree });

    // `status` also works for repositories without an initial commit, unlike
    // `diff HEAD`. The paths are informational only, but reporting them
    // should never turn a successful restore into a failed rewind.
    const status = await runGit(['status', '--porcelain', '--untracked-files=all'], cwd);
    return {
      canRewind: true,
      filesChanged: status
        .split('\n')
        .filter(Boolean)
        .map((line) => line.slice(3)),
    };
  } catch (err) {
    return {
      canRewind: false,
      filesChanged: [],
      error: `Failed to restore Git checkpoint: ${errorMessage(err)}`,
    };
  }
}

/**
 * Point a forked thread's message at the source thread's checkpoint, so the
 * fork can rewind to turns it inherited. Refs share the same tree objects, so
 * this costs nothing. Returns false when the source message has no checkpoint.
 */
export async function copyGitCheckpoint(params: {
  cwd: string;
  from: { threadId: string; messageId: string };
  to: { threadId: string; messageId: string };
}): Promise<boolean> {
  const { cwd, from, to } = params;
  const trees: string[] = [];
  for (const kind of CHECKPOINT_KINDS) {
    const tree = await gitWrite(
      ['rev-parse', '--verify', '--quiet', checkpointRef(from.threadId, from.messageId, kind)],
      { cwd, reject: false },
    );
    if (tree.exitCode !== 0) return false;
    trees.push(tree.stdout.trim());
  }
  for (const [i, kind] of CHECKPOINT_KINDS.entries()) {
    await runGit(['update-ref', checkpointRef(to.threadId, to.messageId, kind), trees[i]], cwd);
  }
  return true;
}
