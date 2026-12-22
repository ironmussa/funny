/**
 * Change notifications for one checkout from gitoxide's repository monitor:
 * its `HEAD`, the shared refs (loose and packed), its index, operation state
 * and the linked-worktree registry. The checkout's files are not watched, so
 * an edit that is not staged notifies nothing.
 *
 * gitoxide publishes everything when a monitor starts; that first call is not
 * passed on, so a new watch does not look like a change.
 */

import { internal, type DomainError } from '@funny/shared/errors';
import { err, Result } from 'neverthrow';

import { getNativeGit, type NativeRepositoryChange } from './native.js';

export type RepositoryChange = NativeRepositoryChange;

export interface RepositoryWatch {
  /** Stop watching. Idempotent. */
  close(): void;
}

/**
 * Watch the checkout at `cwd` (a repository or a linked worktree root). Fails
 * when the native module lacks the monitor or cannot open the repository:
 * callers keep their own watcher then.
 */
export function watchRepository(
  cwd: string,
  onChange: (change: RepositoryChange) => void,
): Result<RepositoryWatch, DomainError> {
  const monitor = getNativeGit()?.monitorRepository;
  if (!monitor) return err(internal('native repository monitor unavailable'));
  let started = false;
  const start = Result.fromThrowable(
    () =>
      monitor(cwd, (change) => {
        if (!started) {
          started = true;
          if (change.errors.length === 0) return;
        }
        onChange(change);
      }),
    (error) => internal(error instanceof Error ? error.message : String(error)),
  );
  return start().map((handle) => ({ close: () => handle.close() }));
}
