/**
 * Tells the server's own work that a sandbox thread failed before its agent
 * worked. The server writes that status itself, so no runner reports it, and
 * whoever follows the thread by its runner's events (an automation's run) would
 * wait for ever. Set from outside: this folder knows none of them.
 */

import { errorMessage } from '@funny/shared/errors';

import { log } from '../../lib/logger.js';

type FailureListener = (threadId: string) => Promise<void>;

let listener: FailureListener | null = null;

export function onSandboxThreadFailed(next: FailureListener | null): void {
  listener = next;
}

/** Never fails. */
export async function notifySandboxThreadFailed(threadId: string): Promise<void> {
  try {
    await listener?.(threadId);
  } catch (error) {
    log.error('Could not end the work of a failed sandbox thread', {
      namespace: 'thread-sandboxes',
      threadId,
      error: errorMessage(error),
    });
  }
}
