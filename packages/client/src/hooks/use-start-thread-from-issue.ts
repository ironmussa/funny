import { useCallback } from 'react';

import { newThreadInGrid } from '@/components/live-columns/grid-thread-opener';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { buildPath } from '@/lib/url';
import { useUIStore } from '@/stores/ui-store';

type IssueContext = Parameters<
  ReturnType<typeof useUIStore.getState>['startNewThreadFromIssue']
>[1];

/**
 * Opens the new-thread composer with the issue's prompt written, for the user
 * to finish and send: in a new column while the grid is shown, else in the
 * project's own composer (whose route is needed too: from a thread's URL the
 * route sync would re-select that thread and drop the composer).
 */
export function useStartThreadFromIssue(): (projectId: string, issue: IssueContext) => void {
  const navigate = useStableNavigate();
  return useCallback(
    (projectId, issue) => {
      if (newThreadInGrid(projectId, issue.prompt).shown) return;
      useUIStore.getState().startNewThreadFromIssue(projectId, issue);
      navigate(buildPath(`/projects/${projectId}`));
    },
    [navigate],
  );
}
