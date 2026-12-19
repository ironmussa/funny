/**
 * Threads being rewound in this runner. A rewind restores files, deletes the
 * messages after its anchor and drops the provider session; a follow-up that
 * started the agent in the middle would lose its message and run on restored
 * files with a session the rewind then clears. `sendMessage` refuses one while
 * the thread is claimed here, and a rewind refuses a thread already claimed.
 */
import { ThreadServiceError } from './helpers.js';

const rewinding = new Set<string>();

/** Claim `threadId` for a rewind; false when another rewind holds it. */
export function claimRewind(threadId: string): boolean {
  if (rewinding.has(threadId)) return false;
  rewinding.add(threadId);
  return true;
}

export function releaseRewind(threadId: string): void {
  rewinding.delete(threadId);
}

export function isRewinding(threadId: string): boolean {
  return rewinding.has(threadId);
}

/** A follow-up during a rewind: 409 (the rewind would delete it and clear its session). */
export function refuseWhileRewinding(threadId: string): void {
  if (rewinding.has(threadId)) {
    throw new ThreadServiceError('The thread is being rewound; send the message after it', 409);
  }
}
