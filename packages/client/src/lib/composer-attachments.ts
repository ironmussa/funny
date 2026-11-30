/**
 * A way to hand a file to a thread's prompt composer from somewhere else in
 * the window (the Desktop dock's "attach this frame"). The composer of a
 * thread listens while it is mounted; with several composers of one thread
 * (the thread view and a grid cell), the one mounted last receives the file,
 * so it is attached once.
 */

type FileListener = (file: File) => void;

const listeners = new Map<string, FileListener[]>();

/** Receive the files sent to this thread's composer. Returns the unsubscribe. */
export function onComposerFile(threadId: string, listener: FileListener): () => void {
  const list = listeners.get(threadId) ?? [];
  list.push(listener);
  listeners.set(threadId, list);
  return () => {
    const current = listeners.get(threadId);
    if (!current) return;
    const next = current.filter((entry) => entry !== listener);
    if (next.length) listeners.set(threadId, next);
    else listeners.delete(threadId);
  };
}

/** Attach a file to the thread's composer. False when no composer of that thread is mounted. */
export function sendFileToComposer(threadId: string, file: File): boolean {
  const receiver = listeners.get(threadId)?.at(-1);
  if (!receiver) return false;
  receiver(file);
  return true;
}
