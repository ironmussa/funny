/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: infrastructure
 *
 * The copy of a sandbox thread's work in its GitHub repository: one commit at
 * the hidden ref `refs/funny/backup/<threadId>`, replaced by each new copy. It
 * is not a branch, and GitHub Actions does not run for it.
 *
 * The commit's tree is the whole working tree (uncommitted and untracked files
 * too, with the exclusions of `snapshotWorktreeTrees`), its parents keep alive
 * the commits the work needs (HEAD, the index, every local branch), and its
 * message says which is which. Nothing here touches the user's branch, index
 * or commits while copying.
 */

import { gitRead, gitWrite, type ProcessOptions } from '@funny/core/git';
import { errorMessage, processError, type DomainError } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { redactGithubToken } from '../utils/github-clone-url.js';
import {
  restoreWorktreeTrees,
  SNAPSHOT_IDENTITY,
  snapshotWorktreeTrees,
} from './git-checkpoints.js';

const BACKUP_REF_PREFIX = 'refs/funny/backup';
/** Where a copy is fetched to while it is put back; removed afterwards. */
const RESTORE_REF = 'refs/funny/restore';
/** The first copy may upload much; one that hangs must not hold the next. */
const TRANSFER_TIMEOUT_MS = 3 * 60_000;

const sha = z.string().regex(/^[0-9a-f]{40,64}$/);

/** What the copy's commit message says about its parents. */
const backupManifestSchema = z.object({
  version: z.literal(1),
  /** The commit the work was on, or null in a repository without commits. */
  head: sha.nullable(),
  /** The branch checked out, or null when HEAD was detached. */
  branch: z.string().nullable(),
  /** The commit whose tree is the index. */
  index: sha,
  /** Every local branch and its tip. */
  branches: z.array(z.object({ name: z.string(), tip: sha })),
});
type BackupManifest = z.infer<typeof backupManifestSchema>;

/** The repository a copy goes to or comes from, and git's credentials for it. */
export interface BackupRemote {
  url: string;
  env: ProcessOptions['env'];
}

export interface PushedBackup {
  /** Identifies the copied state: the same work gives the same fingerprint. */
  fingerprint: string;
  /** False when the work is what `previous` already copied: nothing was sent. */
  pushed: boolean;
}

export type RestoredBackup = { found: false } | { found: true; savedAt: string };

function backupRef(threadId: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(threadId)) throw new Error('Invalid thread ID for a backup');
  return `${BACKUP_REF_PREFIX}/${threadId}`;
}

type GitRunner = typeof gitRead;

async function run(git: GitRunner, args: string[], options: ProcessOptions): Promise<string> {
  const result = await git(args, { ...options, reject: false });
  if (result.exitCode !== 0) {
    throw new Error(redactGithubToken(result.stderr.trim()) || `git ${args[0]} failed`);
  }
  return result.stdout.trim();
}

/** The trimmed output, or null when git answers with an error (an absent ref). */
async function optional(args: string[], cwd: string): Promise<string | null> {
  const result = await gitRead(args, { cwd, reject: false });
  return result.exitCode === 0 ? result.stdout.trim() || null : null;
}

async function localBranches(cwd: string): Promise<BackupManifest['branches']> {
  const listed = await run(
    gitRead,
    ['for-each-ref', 'refs/heads', '--format=%(objectname) %(refname)'],
    { cwd },
  );
  return listed
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const space = line.indexOf(' ');
      return { tip: line.slice(0, space), name: line.slice(space + 1 + 'refs/heads/'.length) };
    });
}

async function pushBackup(
  threadId: string,
  cwd: string,
  remote: BackupRemote,
  previous: string | undefined,
): Promise<PushedBackup> {
  const ref = backupRef(threadId);
  const head = await optional(['rev-parse', '--verify', '--quiet', 'HEAD'], cwd);
  const branch = await optional(['symbolic-ref', '--quiet', '--short', 'HEAD'], cwd);
  const branches = await localBranches(cwd);
  const { worktreeTree, indexTree } = await snapshotWorktreeTrees(cwd);
  const fingerprint = JSON.stringify([head, branch, branches, worktreeTree, indexTree]);
  if (fingerprint === previous) return { fingerprint, pushed: false };

  const commit = (tree: string, parents: string[], message: string) =>
    run(gitRead, ['commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-F', '-'], {
      cwd,
      env: SNAPSHOT_IDENTITY,
      stdin: message,
    });
  const index = await commit(indexTree, head ? [head] : [], 'funny backup index');
  const manifest: BackupManifest = { version: 1, head, branch, index, branches };
  const parents = new Set([...(head ? [head] : []), index, ...branches.map((b) => b.tip)]);
  const backup = await commit(worktreeTree, [...parents], JSON.stringify(manifest));

  // The project's own hooks (a pre-push that runs its tests) are not for this
  // copy, and must not run with its credentials.
  await run(
    gitRead,
    ['-c', 'core.hooksPath=/dev/null', 'push', '--quiet', remote.url, `+${backup}:${ref}`],
    { cwd, env: remote.env, timeout: TRANSFER_TIMEOUT_MS },
  );
  return { fingerprint, pushed: true };
}

/**
 * The manifest of the fetched copy. Anyone who may push to the repository may
 * have written it: every commit it names must be a parent of the copy, and
 * every branch a valid branch name.
 */
async function readManifest(cwd: string): Promise<BackupManifest> {
  const body = await run(gitRead, ['show', '-s', '--format=%B', RESTORE_REF], { cwd });
  const parsed = parseStoredJson(backupManifestSchema, body, 'sandbox backup');
  if (!parsed.ok) throw new Error('The copy of the work is not readable');
  const manifest = parsed.value;
  const parents = new Set(
    (await run(gitRead, ['show', '-s', '--format=%P', RESTORE_REF], { cwd })).split(' '),
  );
  const named = [manifest.head, manifest.index, ...manifest.branches.map((b) => b.tip)];
  const names = [...manifest.branches.map((b) => b.name), manifest.branch];
  const validNames = await Promise.all(
    names.flatMap((name) =>
      name === null ? [] : [optional(['check-ref-format', '--branch', name], cwd)],
    ),
  );
  if (named.some((id) => id !== null && !parents.has(id)) || validNames.includes(null)) {
    throw new Error('The copy of the work is not valid');
  }
  return manifest;
}

/** Put the copy's commits, branches, index and files back in a fresh clone. */
async function applyBackup(cwd: string): Promise<void> {
  const { head, branch, index, branches } = await readManifest(cwd);
  const write = (args: string[]) => run(gitWrite, args, { cwd, timeout: TRANSFER_TIMEOUT_MS });
  if (head) {
    // Detached first: a branch that is checked out must not move under it.
    await write(['checkout', '--quiet', '--force', '--detach', head]);
    for (const { name, tip } of branches) {
      await write(['update-ref', `refs/heads/${name}`, tip]);
      const upstream = await optional(
        ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${name}`],
        cwd,
      );
      if (upstream) await write(['branch', '--quiet', `--set-upstream-to=origin/${name}`, name]);
    }
  }
  if (branch) await write(['symbolic-ref', 'HEAD', `refs/heads/${branch}`]);
  await restoreWorktreeTrees(cwd, {
    worktreeTree: await run(gitRead, ['rev-parse', `${RESTORE_REF}^{tree}`], { cwd }),
    indexTree: await run(gitRead, ['rev-parse', `${index}^{tree}`], { cwd }),
  });
}

async function restoreBackup(
  threadId: string,
  cwd: string,
  remote: BackupRemote,
): Promise<RestoredBackup> {
  const ref = backupRef(threadId);
  const transfer = { cwd, env: remote.env, timeout: TRANSFER_TIMEOUT_MS };
  // Asked apart from the fetch: "no copy" and "GitHub did not answer" differ.
  if (!(await run(gitRead, ['ls-remote', remote.url, ref], transfer))) return { found: false };
  await run(
    gitWrite,
    ['fetch', '--quiet', '--no-tags', remote.url, `+${ref}:${RESTORE_REF}`],
    transfer,
  );
  const savedAt = await run(gitRead, ['show', '-s', '--format=%cI', RESTORE_REF], { cwd });
  await applyBackup(cwd);
  await run(gitWrite, ['update-ref', '-d', RESTORE_REF], { cwd });
  return { found: true, savedAt: new Date(savedAt).toISOString() };
}

/**
 * Copy the work in `cwd` to the thread's hidden ref on `remote`. Nothing is
 * sent when it is what `previous` (the last copy's fingerprint) already holds.
 */
export function pushSandboxBackup(input: {
  threadId: string;
  cwd: string;
  remote: BackupRemote;
  previous?: string;
}): ResultAsync<PushedBackup, DomainError> {
  return ResultAsync.fromPromise(
    pushBackup(input.threadId, input.cwd, input.remote, input.previous),
    (error) => processError(errorMessage(error), 1),
  );
}

/**
 * Put the thread's copy back in `cwd`, a clone no agent has worked in yet.
 * `found: false` only when the repository answered that there is no copy; any
 * other failure is an error, so work is never started over a copy that exists.
 */
export function restoreSandboxBackup(input: {
  threadId: string;
  cwd: string;
  remote: BackupRemote;
}): ResultAsync<RestoredBackup, DomainError> {
  return ResultAsync.fromPromise(restoreBackup(input.threadId, input.cwd, input.remote), (error) =>
    processError(errorMessage(error), 1),
  );
}
