/**
 * A repository's cleanup, run by funny when it chooses to: `git gc --auto`,
 * with git's own thresholds and expiry (unreachable objects are kept two weeks
 * by default) and the repository's own configuration.
 */

import type { DomainError } from '@funny/shared/errors';
import { errAsync, ok, okAsync, ResultAsync } from 'neverthrow';

import { toDomainError } from './errors.js';
import { pathExists } from './path-validation.js';
import { buildProcessEnv, execute, gitRead, ProcessExecutionError } from './process.js';

/** Git's messages are read below: ask for them untranslated. */
const UNTRANSLATED = { LC_ALL: 'C' };

/**
 * The git directory the worktrees of a repository share, which identifies the
 * repository, or null when `cwd` is gone or in no repository.
 */
export function gitCommonDir(cwd: string): ResultAsync<string | null, DomainError> {
  return ResultAsync.fromSafePromise(pathExists(cwd)).andThen((exists) => {
    if (!exists) return ok(null);
    const args = ['rev-parse', '--path-format=absolute', '--git-common-dir'];
    return ResultAsync.fromPromise(gitRead(args, { cwd, env: UNTRANSLATED }), (error) => error)
      .map((result) => result.stdout.trim() || null)
      .orElse((error) => {
        const outside =
          error instanceof ProcessExecutionError && /not a git repository/i.test(error.stderr);
        return outside ? okAsync(null) : errAsync(toDomainError(error));
      });
  });
}

/**
 * Whether the user turned git's automatic maintenance off (`git maintenance
 * register` does): `git gc --auto` reads only `gc.auto`, so funny asks.
 */
function maintenanceTurnedOff(cwd: string): ResultAsync<boolean, DomainError> {
  const args = ['config', '--type=bool', '--default=true', '--get', 'maintenance.auto'];
  return ResultAsync.fromPromise(gitRead(args, { cwd }), toDomainError).map(
    ({ stdout }) => stdout.trim() === 'false',
  );
}

export interface RepositoryCleanup {
  /** False when nothing was done: it was under git's thresholds, or its user turned this off. */
  cleaned: boolean;
  /** Recent unreachable objects still keep it over the threshold: another run now would do the same. */
  stillOverThreshold: boolean;
}

export interface CleanUpOptions {
  signal?: AbortSignal;
  /** Runs a command at the lowest disk priority; plain git runs where it is missing. */
  ionice?: string;
}

/**
 * `git gc --auto` in the foreground, so its length and result are known. It
 * has no deadline (a large repository takes minutes) and takes no place in the
 * command pools, so funny's other git commands go on meanwhile. The signal ends
 * everything git started (`repack`, `pack-objects`), not only git itself.
 */
export function cleanUpRepository(
  cwd: string,
  { signal, ionice = 'ionice' }: CleanUpOptions = {},
): ResultAsync<RepositoryCleanup, DomainError> {
  const gc = ['-c', 'gc.autoDetach=false', 'gc', '--auto'];
  // The PATH git commands get: with ionice in front, `execute` does not add it.
  const { PATH } = buildProcessEnv();
  const env = PATH ? { ...UNTRANSLATED, PATH } : UNTRANSLATED;
  const run = (command: string, args: string[]) =>
    ResultAsync.fromPromise(
      execute(command, args, {
        cwd,
        env,
        signal,
        timeout: 0,
        skipPool: true,
        killProcessGroup: 'on-cancel',
        groupSignal: 'SIGTERM',
        awaitEndOnCancel: true,
      }),
      (error) => error,
    );
  // Idle class; -t: go on when the system refuses the priority.
  const work = () =>
    run(ionice, ['-c', '3', '-t', 'git', ...gc])
      .orElse((error) => {
        const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT';
        return missing ? run('git', gc) : errAsync(error);
      })
      .map(({ stderr }) => ({
        cleaned: stderr.includes('Auto packing the repository'),
        stillOverThreshold: stderr.includes('too many unreachable loose objects'),
      }))
      .mapErr(toDomainError);
  return maintenanceTurnedOff(cwd).andThen((off) =>
    off ? okAsync({ cleaned: false, stillOverThreshold: false }) : work(),
  );
}
