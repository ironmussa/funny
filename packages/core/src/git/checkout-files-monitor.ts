/**
 * Change notifications for the files of one checkout that git does not ignore,
 * staged or not. It costs one inotify watch per folder on Linux, so callers
 * keep it for the few checkouts a user has open (`watchRepository` is the
 * cheap one, for a checkout's git state).
 */

import { internal, type DomainError } from '@funny/shared/errors';
import { err, type Result } from 'neverthrow';

import { type NativeWatch, openNativeMonitor, openNativeMonitorAsync } from './native-monitor.js';
import { getNativeGit, type NativeCheckoutFilesChange } from './native.js';

export type CheckoutFilesWatch = NativeWatch;

export interface CheckoutFilesListener {
  /** One or more files may have changed. */
  onChange(): void;
  /** The watch ended by itself (too many folders, no watches left). */
  onStopped(reason: string): void;
}

/**
 * Watch the files of the checkout at `cwd`, in at most `maxDirectories`
 * folders. Fails without the native monitor, on a checkout it cannot open, and
 * on one whose tracked files are already in more folders than that.
 */
export function watchCheckoutFiles(
  cwd: string,
  maxDirectories: number,
  listener: CheckoutFilesListener,
): Result<CheckoutFilesWatch, DomainError> {
  const monitor = getNativeGit()?.monitorCheckoutFiles;
  if (!monitor) return err(internal('native files monitor unavailable'));
  return openNativeMonitor<NativeCheckoutFilesChange>(
    (report) => monitor(cwd, maxDirectories, report),
    (change) => {
      if (change.stopped !== undefined) listener.onStopped(change.stopped);
      else if (change.changed) listener.onChange();
    },
  );
}

/**
 * Async variant of `watchCheckoutFiles`: opens the repository, reads its index
 * and starts the watcher off the JS event loop. Falls back to the sync variant
 * on older native builds.
 */
export async function watchCheckoutFilesAsync(
  cwd: string,
  maxDirectories: number,
  listener: CheckoutFilesListener,
): Promise<Result<CheckoutFilesWatch, DomainError>> {
  const native = getNativeGit();
  if (native?.monitorCheckoutFilesAsync) {
    const monitor = native.monitorCheckoutFilesAsync;
    return openNativeMonitorAsync<NativeCheckoutFilesChange>(
      (report) => monitor(cwd, maxDirectories, report),
      (change) => {
        if (change.stopped !== undefined) listener.onStopped(change.stopped);
        else if (change.changed) listener.onChange();
      },
    );
  }
  return watchCheckoutFiles(cwd, maxDirectories, listener);
}
