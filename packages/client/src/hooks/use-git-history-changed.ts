import { useEffect } from 'react';

import { readThreadRow } from '@/data/threads/read';
import { useStableCallback } from '@/hooks/use-stable-callback';
import { EVERY_GIT_HISTORY, subscribeGitHistoryChanged } from '@/lib/git-history-invalidation';

/**
 * Call `onChanged` when the runtime reports a change to the history this view
 * shows: its thread's, its project's (any ref of the repository moved), or
 * possibly any (the connection or the runner came back).
 */
export function useGitHistoryChanged(
  threadId: string | undefined,
  projectModeId: string | null,
  onChanged: () => void,
): void {
  const notify = useStableCallback(onChanged);
  useEffect(() => {
    if (!threadId && !projectModeId) return;
    return subscribeGitHistoryChanged((key) => {
      const projectId = threadId ? readThreadRow(threadId)?.projectId : projectModeId;
      if (key === EVERY_GIT_HISTORY || key === threadId || key === projectId) notify();
    });
  }, [threadId, projectModeId, notify]);
}
