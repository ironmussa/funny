/**
 * Remote operations: push, pull, create PR, merge, clone.
 */

import { processError, badRequest, internal, type DomainError } from '@funny/shared/errors';
import { errAsync, ResultAsync } from 'neverthrow';

import { git, gitRemote, gitOptional, type GitIdentityOptions } from './base.js';
import { getCurrentBranch, invalidateRemoteUrlCache } from './branch.js';
import { toDomainError } from './errors.js';
import { gitRead, gitWrite, execute, ProcessExecutionError } from './process.js';

/**
 * Push to remote.
 * With identity.githubToken, `git push` authenticates to github.com over HTTPS
 * without interactive prompts (see `gitRemote`).
 */
export function push(cwd: string, identity?: GitIdentityOptions): ResultAsync<string, DomainError> {
  return getCurrentBranch(cwd).andThen((branch) =>
    gitRemote(['push', '-u', 'origin', branch], cwd, identity),
  );
}

/**
 * Push a SPECIFIC local branch to origin (sets upstream with `-u`), regardless
 * of which branch is currently checked out. Used by the commit-graph "Push
 * branch to origin" action, where the branch is the local-only ref decorating
 * the selected commit — which may not be HEAD. Caller is responsible for passing
 * a branch name that exists locally; git surfaces a clear error otherwise.
 */
export function pushBranch(
  cwd: string,
  branch: string,
  identity?: GitIdentityOptions,
): ResultAsync<string, DomainError> {
  return gitRemote(['push', '-u', 'origin', branch], cwd, identity);
}

/** The repository's remote names (`git remote`), in git's order; none for a repo without remotes. */
export function listRemotes(cwd: string): ResultAsync<string[], DomainError> {
  return ResultAsync.fromPromise(
    (async () => {
      const result = await gitRead(['remote'], { cwd, reject: false });
      if (result.exitCode !== 0) return [];
      return result.stdout
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
    })(),
    toDomainError,
  );
}

/**
 * Add or update the `origin` remote so a local repository can push/pull
 * against an existing empty remote (GitHub, GitLab, Bitbucket, self-hosted…).
 *
 * Accepts only https://, git://, ssh:// URLs or the `git@host:path` SCP-like
 * form. Any other shape is rejected to keep this out of reach of command
 * injection or file:// side-effects.
 */
export function setOrigin(cwd: string, url: string): ResultAsync<void, DomainError> {
  const trimmed = url.trim();
  const allowed = /^(https?:\/\/|git:\/\/|ssh:\/\/|git@[^\s:]+:)/;
  if (!trimmed || !allowed.test(trimmed)) {
    return errAsync(
      badRequest('Invalid remote URL. Use https://, ssh://, git://, or git@host:path form.'),
    );
  }
  return ResultAsync.fromPromise(
    (async () => {
      const existing = await gitOptional(['remote', 'get-url', 'origin'], cwd);
      const args = existing
        ? ['remote', 'set-url', 'origin', trimmed]
        : ['remote', 'add', 'origin', trimmed];
      const result = await gitWrite(args, { cwd });
      if (result.exitCode !== 0) {
        throw processError(
          result.stderr.trim() || 'Failed to configure origin',
          result.exitCode,
          result.stderr,
        );
      }
      invalidateRemoteUrlCache(cwd);
    })(),
    toDomainError,
  );
}

/**
 * Strategy used when `git pull` encounters diverging branches.
 * - `ff-only` → require fast-forward; fail if histories diverged (default, safest)
 * - `merge`   → create a merge commit (`git pull --no-ff`)
 * - `rebase`  → rebase local commits onto upstream (`git pull --rebase`)
 */
export type PullStrategy = 'ff-only' | 'merge' | 'rebase';

/**
 * Pull from remote using the given strategy.
 * When `strategy` is omitted it defaults to `ff-only`.
 */
export function pull(
  cwd: string,
  strategy: PullStrategy = 'ff-only',
  identity?: GitIdentityOptions,
): ResultAsync<string, DomainError> {
  const args =
    // oxlint-disable-next-line anti-slop-effect/prefer-effect-match -- plain literal ternary, not an Effect tagged union
    strategy === 'rebase'
      ? ['pull', '--rebase']
      : strategy === 'merge'
        ? ['pull', '--no-ff']
        : ['pull', '--ff-only'];
  return gitRemote(args, cwd, identity);
}

/**
 * Create a pull request using GitHub CLI.
 * When identity.githubToken is provided, passes GH_TOKEN env var for authentication.
 */
export function createPR(
  cwd: string,
  title: string,
  body: string,
  baseBranch?: string,
  identity?: GitIdentityOptions,
  options: { draft?: boolean } = {},
): ResultAsync<string, DomainError> {
  const args = ['pr', 'create', '--title', title, '--body', body];
  if (baseBranch) {
    args.push('--base', baseBranch);
  }
  if (options.draft) args.push('--draft');
  const env = identity?.githubToken ? { GH_TOKEN: identity.githubToken } : undefined;
  return ResultAsync.fromPromise(
    execute('gh', args, { cwd, timeout: 30_000, env }).then((r) => r.stdout.trim()),
    (error) => {
      if (error instanceof ProcessExecutionError) {
        return processError(error.message, error.exitCode, error.stderr);
      }
      return internal(String(error));
    },
  );
}

/** `git merge` arguments that record a merge commit of `featureBranch` into `targetBranch`. */
function mergeCommitArgs(
  featureBranch: string,
  targetBranch: string,
  identity?: GitIdentityOptions,
): string[] {
  // Sanitize branch names in commit message to prevent injection via crafted branch names
  const safeFB = featureBranch.replace(/['\n\r\\]/g, '');
  const safeTB = targetBranch.replace(/['\n\r\\]/g, '');
  const args = ['merge', '--no-ff', featureBranch, '-m', `Merge branch '${safeFB}' into ${safeTB}`];
  if (identity?.author) {
    args.push('--author', `${identity.author.name} <${identity.author.email}>`);
  }
  return args;
}

/**
 * Merge a feature branch into a target branch.
 * Must be run from the main repo directory (not a worktree).
 *
 * When worktreePath is provided, the feature branch is rebased onto
 * the target branch first (inside the worktree) and then fast-forwarded
 * into it, so the target's history stays linear: no merge commit. If the
 * rebase hits conflicts it is aborted and the error is returned without
 * touching the target.
 *
 * Without a worktreePath the branch is not rebased (it may be checked out
 * where funny does not own it), and the merge creates a merge commit.
 */
export function mergeBranch(
  cwd: string,
  featureBranch: string,
  targetBranch: string,
  identity?: GitIdentityOptions,
  worktreePath?: string,
): ResultAsync<string, DomainError> {
  return ResultAsync.fromPromise(
    (async () => {
      // ── 1. Rebase feature branch onto target (inside worktree) ──
      if (worktreePath) {
        const rebaseResult = await git(['rebase', targetBranch], worktreePath);
        if (rebaseResult.isErr()) {
          await gitWrite(['rebase', '--abort'], { cwd: worktreePath, reject: false });
          throw badRequest(
            `Rebase failed — there are conflicts between your branch and ${targetBranch}. ` +
              `Resolve them in the worktree and try again.`,
          );
        }
      }

      // ── 2. Validate main working tree is clean ──
      // A read: run it in the read pool, not behind (or blocking) local writes.
      const status = await gitRead(['status', '--porcelain'], { cwd });
      if (status.stdout.trim()) {
        throw badRequest(
          'Cannot merge: the main working tree has uncommitted changes. Please commit or stash changes first.',
        );
      }

      const branchResult = await getCurrentBranch(cwd);
      if (branchResult.isErr()) throw branchResult.error;
      const originalBranch = branchResult.value;

      // ── 3. Merge into target ──
      try {
        const checkoutResult = await git(['checkout', targetBranch], cwd);
        if (checkoutResult.isErr()) throw checkoutResult.error;

        const mergeResult = await git(
          worktreePath
            ? ['merge', '--ff-only', featureBranch]
            : mergeCommitArgs(featureBranch, targetBranch, identity),
          cwd,
        );
        if (mergeResult.isErr()) throw mergeResult.error;
        return mergeResult.value;
      } catch (error) {
        await gitWrite(['merge', '--abort'], { cwd, reject: false });
        await gitWrite(['checkout', originalBranch], { cwd, reject: false });
        throw error;
      }
    })(),
    toDomainError,
  );
}
