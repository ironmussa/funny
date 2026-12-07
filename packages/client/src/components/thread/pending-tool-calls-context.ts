import { createContext, useContext, useMemo } from 'react';

import { pendingToolCallIds } from '@/lib/pending-tool-calls';

const EMPTY: ReadonlySet<string> = new Set();

/**
 * The ids of the tool calls still in progress in the shown thread
 * (`pendingToolCallIds`). A list that provides none shows every call as done.
 */
export const PendingToolCallsContext = createContext<ReadonlySet<string>>(EMPTY);

/**
 * The in-progress ids for a message list. Keeps the same set while its ids do
 * not change, so a streamed message does not re-render every tool card.
 */
export function usePendingToolCallIds(
  messages: Parameters<typeof pendingToolCallIds>[0],
  threadStatus: string | undefined,
): ReadonlySet<string> {
  // Tool call ids hold no newline, so the joined ids name the set.
  const key = useMemo(
    () => [...pendingToolCallIds(messages, threadStatus)].join('\n'),
    [messages, threadStatus],
  );
  return useMemo(() => (key ? new Set(key.split('\n')) : EMPTY), [key]);
}

/** Whether the tool call `id` is still in progress. */
export function useToolCallRunning(id: string | undefined): boolean {
  const pending = useContext(PendingToolCallsContext);
  return id !== undefined && pending.has(id);
}

/** The ids of every tool call still in progress in the shown thread. */
export function usePendingToolCalls(): ReadonlySet<string> {
  return useContext(PendingToolCallsContext);
}
