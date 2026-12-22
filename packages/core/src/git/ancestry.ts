/**
 * `git merge-base --is-ancestor`, in-process with gitoxide when the native
 * module has it, else through the git CLI. A failed native call (a revision
 * gitoxide does not resolve, a path it does not open) is asked again of the
 * CLI, so the answer is always git's.
 */

import { badRequest, internal, type DomainError } from '@funny/shared/errors';
import { err, errAsync, ok, okAsync, ResultAsync } from 'neverthrow';

import { getNativeGit } from './native.js';
import { gitRead } from './process.js';
import { isSafeGitRefArg } from './ref-guard.js';

/**
 * Whether `ancestor` is reachable from `descendant` (a commit is its own
 * ancestor). Ok(false) where git exits with 1; an error where git cannot
 * compare them (a revision that is not a commit, exit 128) or for a revision
 * that would read as an option.
 */
export function isAncestor(
  cwd: string,
  ancestor: string,
  descendant: string,
): ResultAsync<boolean, DomainError> {
  if (!isSafeGitRefArg(ancestor) || !isSafeGitRefArg(descendant)) {
    return errAsync(badRequest(`Invalid git revision: ${ancestor} / ${descendant}`));
  }
  return nativeIsAncestor(cwd, ancestor, descendant).andThen((answer) =>
    answer === null ? cliIsAncestor(cwd, ancestor, descendant) : okAsync(answer),
  );
}

/** The native answer, or null when there is none and the CLI must answer. */
function nativeIsAncestor(
  cwd: string,
  ancestor: string,
  descendant: string,
): ResultAsync<boolean | null, never> {
  const native = getNativeGit()?.isAncestor;
  if (!native) return okAsync(null);
  return ResultAsync.fromSafePromise(
    native(cwd, ancestor, descendant).then(
      (answer): boolean | null => answer,
      () => null,
    ),
  );
}

function cliIsAncestor(
  cwd: string,
  ancestor: string,
  descendant: string,
): ResultAsync<boolean, DomainError> {
  return ResultAsync.fromPromise(
    gitRead(['merge-base', '--is-ancestor', ancestor, descendant], { cwd, reject: false }),
    (error) => internal(error instanceof Error ? error.message : String(error)),
  ).andThen((result) => {
    if (result.exitCode === 0) return ok(true);
    if (result.exitCode === 1) return ok(false);
    return err(
      internal(
        `git merge-base --is-ancestor ${ancestor} ${descendant} failed: ${result.stderr.trim()}`,
      ),
    );
  });
}
