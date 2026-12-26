/**
 * Cheap fingerprint of the git state a thread's status depends on (HEAD, its
 * upstream, the given refs and the index file), computed in-process with
 * gitoxide. Used by the git watcher to refresh only the threads whose state
 * moved. Fails when the native module is unavailable: there is no CLI
 * fallback because spawning git here would cost more than the refresh it is
 * meant to avoid.
 */

import { internal, type DomainError } from '@funny/shared/errors';
import { ResultAsync, errAsync } from 'neverthrow';

import { getNativeGit } from './native.js';
import { gitRead } from './process.js';

/** The refs that track `baseBranch` locally and on `origin`. */
export function baseBranchRefs(baseBranch: string | null | undefined): string[] {
  if (!baseBranch) return [];
  const short = baseBranch.replace(/^refs\/heads\//, '').replace(/^origin\//, '');
  return [`refs/heads/${short}`, `refs/remotes/origin/${short}`];
}

export function getRefFingerprint(
  cwd: string,
  extraRefs: string[],
): ResultAsync<string, DomainError> {
  const native = getNativeGit();
  if (!native) return errAsync(internal('native git unavailable'));
  return ResultAsync.fromPromise(native.getRefFingerprint(cwd, extraRefs), (error) =>
    internal(error instanceof Error ? error.message : String(error)),
  );
}

/**
 * The refs the commit graph draws and a branch's status is counted from; funny's
 * own (`refs/funny/*`, written at every turn) are not.
 */
export const GRAPH_REFS = ['refs/heads', 'refs/remotes', 'refs/tags', 'refs/stash'];

/**
 * A string that changes when anything the commit graph draws moves: any branch,
 * remote-tracking branch, tag or stash of the repository, or what is checked
 * out in `cwd` or, by branch, in a linked worktree. Unlike {@link getRefFingerprint} it is not about one thread. It
 * is the ref list itself, not a hash: `movedBranches` compares two of them.
 */
export function getGraphRefsFingerprint(cwd: string): ResultAsync<string, DomainError> {
  const read = Promise.all([
    gitRead(
      ['for-each-ref', '--format=%(HEAD)%(refname) %(objectname) %(worktreepath)', ...GRAPH_REFS],
      { cwd },
    ),
    // The commit of a detached HEAD, which no ref names. Fails before the first commit.
    gitRead(['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd, reject: false }),
  ]);
  return ResultAsync.fromPromise(read, (error) =>
    internal(error instanceof Error ? error.message : String(error)),
  ).map(([refs, head]) => `${head.stdout.trim()}\n${refs.stdout}`);
}
