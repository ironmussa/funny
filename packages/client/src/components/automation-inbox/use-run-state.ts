import type { AutomationRun, InboxThread } from '@funny/shared';

import { useThreadRowField } from '@/data/threads/hooks';

/** What a run shows: its own state, or that its thread waits for the user. */
export type RunShownState = AutomationRun['status'] | 'waiting';

/**
 * A run stays `running` while its thread waits for an approval or an answer, so
 * its own state alone would show a blocked run as one at work. The thread's
 * live row decides; `thread`, a copy as old as the last inbox read, only stands
 * in for it while the run has not ended.
 */
export function useRunShownState(run: AutomationRun, thread?: InboxThread): RunShownState {
  const live = useThreadRowField(run.threadId, (row) => row?.status);
  const status = live ?? (run.status === 'running' ? thread?.status : undefined);
  return status === 'waiting' ? 'waiting' : run.status;
}
