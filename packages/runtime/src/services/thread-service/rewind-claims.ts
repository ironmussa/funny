/**
 * Threads being rewound in this runner, and the sends and approvals preparing
 * a turn of them. A rewind restores files, deletes the messages after its
 * anchor and drops the provider session; a follow-up or an approval that
 * started the agent in the middle would lose its message and run on restored
 * files with a session the rewind then clears.
 *
 * The two exclude each other for their whole length, not only at their first
 * check: a send or an approval holds an admission (`admitTurn`) from its first
 * read through the persistence of its message and the start of the agent, and
 * a rewind is refused while one is held; an admission is refused while the
 * thread is claimed for a rewind, or its worktree reserved for removal. Both
 * are taken with no await before them.
 *
 * A start nobody is waiting for (a command's end or report, a watcher, a queued
 * message) is not refused, it would be lost: it waits for the rewind to end,
 * then holds the thread the same way (`withWakeHeld`).
 */
import { isWorktreeBeingRemoved } from '../worktree-reservations.js';
import { ThreadServiceError } from './helpers.js';

/** Each thread being rewound, with what resolves when its rewind ends. */
const rewinding = new Map<string, { ended: Promise<void>; end: () => void }>();
/** Sends and approvals preparing a turn, per thread. */
const preparing = new Map<string, number>();

/** Claim `threadId` for a rewind; false when another rewind holds it. */
export function claimRewind(threadId: string): boolean {
  if (rewinding.has(threadId)) return false;
  let end!: () => void;
  const ended = new Promise<void>((resolve) => (end = resolve));
  rewinding.set(threadId, { ended, end });
  return true;
}

export function releaseRewind(threadId: string): void {
  const claim = rewinding.get(threadId);
  rewinding.delete(threadId);
  claim?.end();
}

export function isRewinding(threadId: string): boolean {
  return rewinding.has(threadId);
}

/** Whether a send or an approval is preparing a turn of the thread (a rewind must wait). */
export function isPreparingTurn(threadId: string): boolean {
  return (preparing.get(threadId) ?? 0) > 0;
}

/** A follow-up during a rewind: 409 (the rewind would delete it and clear its session). */
function refuseWhileRewinding(threadId: string): void {
  if (rewinding.has(threadId)) {
    throw new ThreadServiceError('The thread is being rewound; send the message after it', 409);
  }
}

/**
 * Admit a send or an approval that prepares a turn of `threadId`: refused (409)
 * while a rewind holds the thread, and a rewind is refused until the returned
 * release runs. Release it once the agent started, or the attempt ended.
 */
export function admitTurn(threadId: string): () => void {
  refuseWhileRewinding(threadId);
  // Its worktree is being removed (`worktree-reservations`): nothing to start in.
  if (isWorktreeBeingRemoved(threadId)) {
    throw new ThreadServiceError("The thread's worktree is being removed", 409);
  }
  return holdTurn(threadId);
}

/** Count one more turn being prepared, until the returned release runs. */
function holdTurn(threadId: string): () => void {
  preparing.set(threadId, (preparing.get(threadId) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (preparing.get(threadId) ?? 1) - 1;
    if (left > 0) preparing.set(threadId, left);
    else preparing.delete(threadId);
  };
}

/**
 * Run a start funny makes on its own (`wake`) once no rewind holds the thread;
 * a rewind asked for before it ends is refused. `wake` must check again that no
 * turn is open: the wait may have been long. It is only for starts, so a
 * removal of the thread's worktree is left to `startAgent`, which refuses.
 */
export async function withWakeHeld<T>(threadId: string, wake: () => Promise<T>): Promise<T> {
  for (let rewind = rewinding.get(threadId); rewind; rewind = rewinding.get(threadId)) {
    await rewind.ended;
  }
  const release = holdTurn(threadId);
  try {
    return await wake();
  } finally {
    release();
  }
}
