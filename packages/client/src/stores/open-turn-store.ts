import { createThreadKeyedStore } from './thread-keyed-store';

/**
 * Threads whose agent has a turn open, as far as this tab has seen: recorded
 * when the agent starts or answers (`agent:status` running, an assistant
 * message), cleared by its result or any other status.
 *
 * A thread held by a command is stored as `running` after its agent's turn
 * ended (openspec `thread-running-while-command-holds`), like a thread whose
 * turn is still open. This is what tells them apart in the thread view. A tab
 * that has seen neither event (it loaded later) knows nothing, and the view
 * then shows the command's wait: a held thread lasts as long as its command, a
 * turn with a running command usually seconds.
 */
const useOpenTurnStore = createThreadKeyedStore<true>((value) => value);

export function markTurnOpen(threadId: string): void {
  const state = useOpenTurnStore.getState();
  if (!state.byThread[threadId]) state.record(threadId, true);
}

export function markTurnEnded(threadId: string): void {
  useOpenTurnStore.getState().clear(threadId);
}

/** Whether this tab saw the thread's agent start a turn that has not ended. */
export function useTurnOpen(threadId: string | undefined): boolean {
  return useOpenTurnStore((state) => (threadId ? !!state.byThread[threadId] : false));
}

/** `useTurnOpen` outside React. */
export function readTurnOpen(threadId: string): boolean {
  return !!useOpenTurnStore.getState().byThread[threadId];
}
