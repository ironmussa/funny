import type { InboxAutomation } from '@funny/shared';
import { useCallback, useState } from 'react';
import { useLocation } from 'react-router-dom';

import { runAgain } from '@/data/automations/actions';
import { useProjectScope } from '@/hooks/use-project-scope';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { inboxRunPath, leftViewOf, withBoardFilters, withLeftView } from '@/lib/left-view';
import { scopedViewPath } from '@/lib/project-scope';
import { buildPath } from '@/lib/url';
import { goToThread } from '@/navigation/go-to-thread';

interface OpenedRun {
  runId: string;
  threadId?: string;
}

/**
 * Opens a run where the user is: its thread beside the inbox when that is
 * shown, else with the other threads; its own page when it has no thread yet.
 */
export function useOpenRun(): (run: OpenedRun, projectId: string, replace?: boolean) => void {
  const navigate = useStableNavigate();
  const { pathname, search } = useLocation();
  const { projectIds } = useProjectScope();
  const besideInbox = leftViewOf(pathname, search).view === 'inbox';
  return useCallback(
    ({ runId, threadId }, projectId, replace = false) => {
      if (!threadId) {
        navigate(buildPath(scopedViewPath(inboxRunPath(runId), projectIds)), { replace });
        return;
      }
      const mapPath = besideInbox
        ? (path: string) => withLeftView(withBoardFilters(path, window.location.search), 'inbox')
        : undefined;
      goToThread(navigate, { id: threadId, projectId, isScratch: false }, { replace, mapPath });
    },
    [navigate, projectIds, besideInbox],
  );
}

/** Runs a failed run again and opens the run that answers it. `starting` while the server does. */
export function useRunAgain() {
  const open = useOpenRun();
  const [starting, setStarting] = useState(false);
  const again = useCallback(
    async (runId: string, { name, projectId }: InboxAutomation) => {
      setStarting(true);
      const started = await runAgain(runId, name);
      setStarting(false);
      if (started.isOk()) open(started.value, projectId);
    },
    [open],
  );
  return { starting, again };
}
