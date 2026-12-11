/**
 * What deleting one branch would do, and deleting it on origin.
 *
 * The local deletion itself is `removeBranch` (worktree.ts), which only the
 * runner's workspace module calls (`check-workspace-removal`). These helpers
 * read the facts that module checks first, and delete the branch on origin.
 */

import { badRequest, type DomainError } from '@funny/shared/errors';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { gitRemote, type GitIdentityOptions } from './base.js';
import { getDefaultBranch } from './branch.js';
import { gitRead } from './process.js';
import { isSafeGitRefArg } from './ref-guard.js';

export interface BranchRemovalFacts {
  branch: string;
  /** A local branch of that name exists. */
  exists: boolean;
  /** The repository's default branch, when it can be told. */
  defaultBranch: string | null;
  /**
   * Commits of the branch that neither the local nor origin's default branch
   * has: what deleting it would lose. 0 when it does not exist.
   */
  unmergedCommits: number;
  /** The checkout the branch is checked out in (main or linked), if any. */
  checkedOutAt: string | null;
  /** `origin/<branch>` exists (as last fetched). */
  hasRemote: boolean;
}

async function refExists(cwd: string, ref: string): Promise<boolean> {
  const result = await gitRead(['show-ref', '--verify', '--quiet', ref], { cwd, reject: false });
  return result.exitCode === 0;
}

/** The checkout `refs/heads/<branch>` is checked out in, from `git worktree list --porcelain`. */
export function checkoutOfBranch(porcelain: string, branch: string): string | null {
  let path: string | null = null;
  for (const line of porcelain.split('\n')) {
    if (line.startsWith('worktree ')) path = line.slice('worktree '.length);
    else if (line === `branch refs/heads/${branch}`) return path;
  }
  return null;
}

async function countUnmerged(
  cwd: string,
  branch: string,
  defaultBranch: string | null,
): Promise<number> {
  const bases: string[] = [];
  if (defaultBranch && defaultBranch !== branch) {
    for (const ref of [`refs/heads/${defaultBranch}`, `refs/remotes/origin/${defaultBranch}`]) {
      if (await refExists(cwd, ref)) bases.push(ref);
    }
  }
  const args = ['rev-list', '--count', `refs/heads/${branch}`];
  if (bases.length > 0) args.push('--not', ...bases);
  const result = await gitRead(args, { cwd, reject: false });
  if (result.exitCode !== 0) throw new Error(result.stderr.trim() || 'git rev-list failed');
  return Number.parseInt(result.stdout.trim(), 10) || 0;
}

/** What deleting `branch` in the repository at `cwd` would do. */
export function branchRemovalFacts(
  cwd: string,
  branch: string,
): ResultAsync<BranchRemovalFacts, DomainError> {
  if (!isSafeGitRefArg(branch)) return errAsync(badRequest(`Invalid git branch: ${branch}`));
  return getDefaultBranch(cwd).andThen((defaultBranch) =>
    ResultAsync.fromPromise(
      (async (): Promise<BranchRemovalFacts> => {
        const exists = await refExists(cwd, `refs/heads/${branch}`);
        const hasRemote = await refExists(cwd, `refs/remotes/origin/${branch}`);
        const worktrees = await gitRead(['worktree', 'list', '--porcelain'], {
          cwd,
          reject: false,
        });
        return {
          branch,
          exists,
          defaultBranch,
          unmergedCommits: exists ? await countUnmerged(cwd, branch, defaultBranch) : 0,
          checkedOutAt: exists ? checkoutOfBranch(worktrees.stdout, branch) : null,
          hasRemote,
        };
      })(),
      (error) => badRequest(`Could not read branch ${branch}: ${String(error)}`),
    ),
  );
}

/** git's answer when the branch is not on origin: already gone. */
function isMissingRemoteRef(message: string): boolean {
  return /remote ref does not exist|unable to delete '[^']*': remote ref/i.test(message);
}

/**
 * Deletes `branch` on origin (`git push origin :refs/heads/<branch>`). A
 * branch origin does not have is already gone (ok).
 */
export function deleteRemoteBranch(
  cwd: string,
  branch: string,
  identity?: GitIdentityOptions,
): ResultAsync<void, DomainError> {
  if (!isSafeGitRefArg(branch)) return errAsync(badRequest(`Invalid git branch: ${branch}`));
  return gitRemote(['push', 'origin', `:refs/heads/${branch}`], cwd, identity)
    .map(() => undefined)
    .orElse((error) => {
      const stderr = error.type === 'PROCESS_ERROR' ? (error.stderr ?? '') : '';
      return isMissingRemoteRef(`${error.message}\n${stderr}`)
        ? okAsync(undefined)
        : errAsync(error);
    });
}
