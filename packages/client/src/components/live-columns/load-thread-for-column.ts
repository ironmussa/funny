import { useThreadStore } from '@/stores/thread-store';

/**
 * How long the compose cell keeps its own anchor on the payload after handing
 * the thread to its column: the column registers in an effect of a later
 * commit, and releasing before that would evict the payload it is about to show.
 */
const HANDOFF_RELEASE_MS = 2000;
/** Past this, the column takes over and shows its own loading state. */
const LOAD_WAIT_CAP_MS = 10_000;

/**
 * Loads a just-created thread's payload before its grid column mounts, so the
 * cell goes from "Preparing…" straight to the conversation instead of passing
 * through the column's loading spinner.
 */
export async function loadThreadForColumn(threadId: string): Promise<void> {
  const { registerLiveThread, unregisterLiveThread } = useThreadStore.getState();
  let cap: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    registerLiveThread(threadId),
    new Promise<void>((resolve) => {
      cap = setTimeout(resolve, LOAD_WAIT_CAP_MS);
    }),
  ]);
  clearTimeout(cap);
  setTimeout(() => unregisterLiveThread(threadId), HANDOFF_RELEASE_MS);
}
