/**
 * What the repository still knows about a worktree thread whose checkout may
 * be gone (openspec `missing-worktree-state`): whether its branch exists, the
 * last commit funny recorded for it, and whether that commit's changes are in
 * its base branch. The state itself is decided by the runtime from these facts.
 *
 * funny records each worktree thread's branch head at the end of its agent
 * turns under `refs/funny/thread-heads/<threadId>`: shared by every worktree
 * of the repository, never pushed, and it keeps the commit from garbage
 * collection, so a branch deleted later can still be told apart and recovered.
 */

import { existsSync } from 'fs';
import { join, normalize, resolve } from 'path';

import { badRequest, internal, type DomainError } from '@funny/shared/errors';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { isAncestor } from './ancestry.js';
import { gitRead, gitWrite } from './process.js';
import { isSafeGitRefArg } from './ref-guard.js';
import { parseWorktreeListPorcelain } from './worktree.js';

export const THREAD_HEAD_REF_PREFIX = 'refs/funny/thread-heads';

const SAFE_THREAD_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** The ref of a thread's recorded head, or null for an id that cannot name one. */
export function threadHeadRef(threadId: string): string | null {
  return SAFE_THREAD_ID.test(threadId) ? `${THREAD_HEAD_REF_PREFIX}/${threadId}` : null;
}

/** Whether a worktree checkout exists at `worktreePath` (its `.git` file is there). */
export function worktreeCheckoutExists(worktreePath: string): boolean {
  return existsSync(join(worktreePath, '.git'));
}

/**
 * Record the commit the checkout at `worktreePath` is on as the thread's head.
 * Resolves the recorded sha, or null when there is nothing to record (no
 * checkout, no commit yet).
 */
export function recordThreadHead(
  worktreePath: string,
  threadId: string,
): ResultAsync<string | null, DomainError> {
  const ref = threadHeadRef(threadId);
  if (!ref) return errAsync(badRequest(`Invalid thread id: ${threadId}`));
  if (!worktreeCheckoutExists(worktreePath)) return okAsync(null);
  return ResultAsync.fromPromise(
    (async () => {
      const head = await gitRead(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], {
        cwd: worktreePath,
        reject: false,
      });
      const sha = head.stdout.trim();
      if (head.exitCode !== 0 || !sha) return null;
      const current = await gitRead(['rev-parse', '--verify', '--quiet', ref], {
        cwd: worktreePath,
        reject: false,
      });
      // Unchanged: no write, which would bump the repository's write generation.
      if (current.stdout.trim() === sha) return sha;
      await gitWrite(['update-ref', ref, sha], { cwd: worktreePath });
      return sha;
    })(),
    (error) => internal(String(error)),
  );
}

/** Drop the thread's recorded head (the thread was archived or deleted). */
export function forgetThreadHead(
  projectPath: string,
  threadId: string,
): ResultAsync<void, DomainError> {
  const ref = threadHeadRef(threadId);
  if (!ref) return okAsync(undefined);
  return ResultAsync.fromPromise(
    gitWrite(['update-ref', '-d', ref], { cwd: projectPath, reject: false }).then(() => undefined),
    (error) => internal(String(error)),
  );
}

export interface ThreadWorktreeTarget {
  threadId: string;
  /** Null once funny removed the worktree and cleared the thread's path. */
  worktreePath: string | null;
  branch?: string | null;
  baseBranch?: string | null;
}

export interface ThreadWorktreeFacts {
  checkoutExists: boolean;
  /** `refs/heads/<branch>` exists. */
  localBranchExists: boolean;
  /** `refs/remotes/origin/<branch>` exists. */
  remoteBranchExists: boolean;
  /** The branch's last commit funny knows of (recorded head, else a stale registration). */
  headCommit: string | null;
  /** `headCommit` is in the repository and can be checked out again. */
  commitExists: boolean;
  /** `headCommit`'s changes are in the base branch. */
  inBase: boolean;
}

/** Facts for a checkout that exists: nothing else is read. */
const PRESENT: ThreadWorktreeFacts = {
  checkoutExists: true,
  localBranchExists: true,
  remoteBranchExists: false,
  headCommit: null,
  commitExists: false,
  inBase: false,
};

async function resolveCommit(repo: string, ref: string): Promise<string | null> {
  const result = await gitRead(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
    cwd: repo,
    reject: false,
  });
  const sha = result.stdout.trim();
  return result.exitCode === 0 && sha ? sha : null;
}

function samePath(a: string, b: string): boolean {
  const clean = (path: string) => normalize(resolve(path)).replace(/[\\/]+$/, '');
  return clean(a) === clean(b);
}

/** The commit a registration of `worktreePath` whose folder is gone still names. */
async function staleRegistrationCommit(repo: string, worktreePath: string): Promise<string | null> {
  const listed = await gitRead(['worktree', 'list', '--porcelain'], { cwd: repo, reject: false });
  if (listed.exitCode !== 0) return null;
  const entry = parseWorktreeListPorcelain(listed.stdout).find((w) =>
    samePath(w.path, worktreePath),
  );
  return entry?.commit ?? null;
}

/**
 * Whether `sha`'s changes are in `base`: `sha` is an ancestor of it, or
 * merging `sha` into it gives the base's own tree (a squash merge already
 * brought them). A conflict, or a git too old for `merge-tree --write-tree`,
 * answers false.
 */
export async function isCommitInBase(repo: string, sha: string, base: string): Promise<boolean> {
  if (!isSafeGitRefArg(sha) || !isSafeGitRefArg(base)) return false;
  if ((await isAncestor(repo, sha, base)).unwrapOr(false)) return true;
  const merged = await gitRead(['merge-tree', '--write-tree', base, sha], {
    cwd: repo,
    reject: false,
  });
  if (merged.exitCode !== 0) return false;
  const mergedTree = merged.stdout.split('\n')[0]?.trim();
  const baseTree = await resolveTree(repo, base);
  return !!mergedTree && mergedTree === baseTree;
}

async function resolveTree(repo: string, ref: string): Promise<string | null> {
  const result = await gitRead(['rev-parse', '--verify', '--quiet', `${ref}^{tree}`], {
    cwd: repo,
    reject: false,
  });
  return result.exitCode === 0 ? result.stdout.trim() : null;
}

/** The base refs to compare against: the local branch, then `origin/<base>`. */
async function baseRefs(repo: string, baseBranch: string | null | undefined): Promise<string[]> {
  if (!isSafeGitRefArg(baseBranch)) return [];
  const refs: string[] = [];
  for (const ref of [`refs/heads/${baseBranch}`, `refs/remotes/origin/${baseBranch}`]) {
    if (await resolveCommit(repo, ref)) refs.push(ref);
  }
  return refs;
}

/** The branch's last commit funny knows of: the recorded head, else a stale registration's. */
async function lastKnownCommit(
  repo: string,
  { threadId, worktreePath }: ThreadWorktreeTarget,
): Promise<string | null> {
  const ref = threadHeadRef(threadId);
  const recorded = ref ? await resolveCommit(repo, ref) : null;
  if (recorded || !worktreePath) return recorded;
  return staleRegistrationCommit(repo, worktreePath);
}

/** Whether `sha`'s changes are in the base branch, local or on `origin`. */
async function isInAnyBase(
  repo: string,
  sha: string,
  baseBranch: string | null | undefined,
): Promise<boolean> {
  for (const base of await baseRefs(repo, baseBranch)) {
    if (await isCommitInBase(repo, sha, base)) return true;
  }
  return false;
}

async function readFacts(
  projectPath: string,
  target: ThreadWorktreeTarget,
): Promise<ThreadWorktreeFacts> {
  const { worktreePath } = target;
  if (worktreePath && worktreeCheckoutExists(worktreePath)) return PRESENT;
  const branch = isSafeGitRefArg(target.branch) ? target.branch : null;
  const localBranchExists = branch
    ? (await resolveCommit(projectPath, `refs/heads/${branch}`)) !== null
    : false;
  const remoteBranchExists = branch
    ? (await resolveCommit(projectPath, `refs/remotes/origin/${branch}`)) !== null
    : false;
  const headCommit = await lastKnownCommit(projectPath, target);
  const commitExists = headCommit ? (await resolveCommit(projectPath, headCommit)) !== null : false;
  const branchGone = !localBranchExists && !remoteBranchExists;
  const inBase =
    !!headCommit &&
    commitExists &&
    branchGone &&
    (await isInAnyBase(projectPath, headCommit, target.baseBranch));
  return {
    checkoutExists: false,
    localBranchExists,
    remoteBranchExists,
    headCommit,
    commitExists,
    inBase,
  };
}

/** Read what the repository at `projectPath` knows about a worktree thread's checkout. */
export function readThreadWorktreeFacts(
  projectPath: string,
  target: ThreadWorktreeTarget,
): ResultAsync<ThreadWorktreeFacts, DomainError> {
  return ResultAsync.fromPromise(readFacts(projectPath, target), (error) =>
    internal(String(error)),
  );
}

/**
 * Create the local branch `branch` again: at `commit` (a recorded head) or,
 * without one, tracking `origin/<branch>`. Refused when the branch exists.
 */
export function recreateBranch(
  projectPath: string,
  branch: string,
  commit: string | null,
): ResultAsync<void, DomainError> {
  if (!isSafeGitRefArg(branch)) return errAsync(badRequest(`Invalid branch: ${branch}`));
  if (commit !== null && !isSafeGitRefArg(commit)) {
    return errAsync(badRequest(`Invalid commit: ${commit}`));
  }
  return ResultAsync.fromPromise(
    (async () => {
      if (await resolveCommit(projectPath, `refs/heads/${branch}`)) {
        throw badRequest(`Branch ${branch} already exists`);
      }
      const args = commit
        ? ['branch', '--no-track', branch, commit]
        : ['branch', '--track', branch, `origin/${branch}`];
      const created = await gitWrite(args, { cwd: projectPath, reject: false });
      if (created.exitCode !== 0) {
        throw badRequest(`Could not create branch ${branch}: ${created.stderr.trim()}`);
      }
    })(),
    (error) => {
      // SAFETY: the block throws DomainErrors; anything else is wrapped.
      const candidate = error as DomainError;
      return candidate.type ? candidate : internal(String(error));
    },
  );
}
