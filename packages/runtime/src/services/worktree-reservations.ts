/**
 * Threads whose worktree is being removed in this runner. Removing a worktree
 * awaits its validation and the stop of the processes inside before it
 * deletes the folder (`cleanupWorkspace`), and the removal may be forced: an
 * agent started during those waits would work in a folder about to go.
 *
 * A removal reserves the thread with no await after its last check that no
 * turn is open or preparing, and holds it until the folder is gone. While it
 * is held, `startAgent` refuses to start the thread's agent, and a send or an
 * approval is refused before it saves anything (`admitTurn`).
 */

const removing = new Set<string>();

/**
 * Reserve `threadId` for removing its worktree; null when `inUse` (a turn is
 * open or preparing) or another removal holds it. Release it once removed.
 */
export function reserveForRemoval(threadId: string, inUse: boolean): (() => void) | null {
  if (inUse || removing.has(threadId)) return null;
  removing.add(threadId);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    removing.delete(threadId);
  };
}

/** Whether the thread's worktree is being removed: its agent must not start. */
export function isWorktreeBeingRemoved(threadId: string): boolean {
  return removing.has(threadId);
}
