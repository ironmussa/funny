import { internal, type DomainError } from '@funny/shared/errors';
import { err, ok, Result } from 'neverthrow';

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

/**
 * Async variant of `openNativeMonitor`: opens the repository and registers
 * watches off the JS event loop.
 */
export async function openNativeMonitorAsync<Change>(
  start: (report: (change: Change) => void) => Promise<NativeRepositoryMonitor>,
  listener: (change: Change) => void,
): Promise<Result<NativeWatch, DomainError>> {
  let closed = false;
  try {
    const handle = await start((change) => {
      if (!closed) listener(change);
    });
    return ok({
      close: () => {
        closed = true;
        handle.close();
      },
    });
  } catch (error) {
    return err(internal(error instanceof Error ? error.message : String(error)));
  }
}
