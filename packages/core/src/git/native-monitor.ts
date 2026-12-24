import { internal, type DomainError } from '@funny/shared/errors';
import { Result } from 'neverthrow';

import type { NativeRepositoryMonitor } from './native.js';

/** A running native watch. */
export interface NativeWatch {
  /** Stop watching. Idempotent; nothing is reported after it. */
  close(): void;
}

/**
 * Start a native monitor whose calls reach `listener` until the watch is
 * closed: one may already be queued then.
 */
export function openNativeMonitor<Change>(
  start: (report: (change: Change) => void) => NativeRepositoryMonitor,
  listener: (change: Change) => void,
): Result<NativeWatch, DomainError> {
  let closed = false;
  const open = Result.fromThrowable(
    () =>
      start((change) => {
        if (!closed) listener(change);
      }),
    (error) => internal(error instanceof Error ? error.message : String(error)),
  );
  return open().map((handle) => ({
    close: () => {
      closed = true;
      handle.close();
    },
  }));
}
