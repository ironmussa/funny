import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

import { useThreadRowField } from '@/data/threads/hooks';
import { parseRoute } from '@/hooks/route-parser';
import { useFocusedThreadId } from '@/hooks/use-focused-thread-id';
import { useThreadHistoryStore } from '@/stores/thread-history-store';

/**
 * Pushes the focused thread into the thread-history stack whenever it changes:
 * the thread the URL names, or the grid's selected column, which no URL names.
 * An entry matching the current head is a no-op, so Alt+Left/Right navigations
 * (which mutate `past`/`future` to already match the target) don't get
 * re-pushed.
 */
export function useThreadHistoryTracker() {
  const threadId = useFocusedThreadId();
  const { pathname } = useLocation();
  const route = parseRoute(pathname);
  // '' for a scratch thread; undefined until its row loads, unless the URL says.
  const rowProjectId = useThreadRowField(threadId, (thread) =>
    thread ? (thread.projectId ?? '') : undefined,
  );
  const routeProjectId = route.threadId === threadId ? (route.projectId ?? '') : undefined;
  const projectId = rowProjectId ?? routeProjectId;

  useEffect(() => {
    if (!threadId || projectId === undefined) return;
    useThreadHistoryStore
      .getState()
      .pushThread({ projectId, threadId, ...(projectId === '' && { isScratch: true }) });
  }, [threadId, projectId]);
}
