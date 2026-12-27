/**
 * Change notifications for one checkout from gitoxide's repository monitor:
 * its `HEAD`, the shared refs (loose and packed), its index, operation state
 * and the linked-worktree registry. The checkout's files are not watched here,
 * so an edit that is not staged notifies nothing: `checkout-files-monitor.ts`
 * watches them, for the few checkouts open on screen.
 *
 * gitoxide publishes everything when a monitor starts, whether or not it
 * changed. That first call is passed on: a commit made while the watch started
 * is only in it. Callers compare what they read before with what is there now.
 */

import { internal, type DomainError } from '@funny/shared/errors';
import { err, type Result } from 'neverthrow';

import { type NativeWatch, openNativeMonitor, openNativeMonitorAsync } from './native-monitor.js';
import { getNativeGit, type NativeRepositoryChange } from './native.js';

export type RepositoryChange = NativeRepositoryChange;

export type RepositoryWatch = NativeWatch;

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
  return openNativeMonitor<RepositoryChange>((report) => monitor(cwd, report), onChange);
}

/**
 * Async variant of `watchRepository`: opens the repository and registers
 * watches on a background worker thread so slow filesystems never block the
 * JS event loop. Falls back to `watchRepository` on older native builds.
 */
export async function watchRepositoryAsync(
  cwd: string,
  onChange: (change: RepositoryChange) => void,
): Promise<Result<RepositoryWatch, DomainError>> {
  const native = getNativeGit();
  if (native?.monitorRepositoryAsync) {
    const monitor = native.monitorRepositoryAsync;
    return openNativeMonitorAsync<RepositoryChange>((report) => monitor(cwd, report), onChange);
  }
  return watchRepository(cwd, onChange);
}
