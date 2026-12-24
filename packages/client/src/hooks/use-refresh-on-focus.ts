import { useEffect } from 'react';

import { fetchForThread, fetchProjectStatus } from '@/data/git-status/actions';
import { createClientLogger } from '@/lib/client-logger';
import { useProjectStore } from '@/stores/project-store';
import { useReviewPaneStore } from '@/stores/review-pane-store';
import { useThreadStore } from '@/stores/thread-store';

const log = createClientLogger('refresh-on-focus');

/** A tab that becomes visible also gets the focus: one refresh for both. */
const SAME_RETURN_MS = 1_000;

/**
 * Refreshes git state whenever the tab becomes visible or the window gets the
 * focus: with funny and an editor side by side the tab is never hidden. This
 * catches external changes the runner did not report.
 *
 * Only refreshes the surfaces the user is actually looking at — the active
 * thread and the selected project — to avoid fanning out one request per
 * known project and tripping the server's per-user rate limit.
 */
export function useRefreshOnFocus() {
  useEffect(() => {
    let refreshedAt = -Infinity;
    const onReturn = () => {
      if (document.visibilityState !== 'visible') return;
      const now = performance.now();
      if (now - refreshedAt < SAME_RETURN_MS) return;
      refreshedAt = now;

      const { selectedProjectId } = useProjectStore.getState();
      const { activeThread } = useThreadStore.getState();

      if (selectedProjectId) {
        fetchProjectStatus(selectedProjectId, true);
      }

      if (activeThread?.id) {
        fetchForThread(activeThread.id, true);
        // Triggers useAutoRefreshDiff in ReviewPane to re-fetch the diff.
        useReviewPaneStore.getState().notifyDirty(activeThread.id);
      }

      log.debug('refreshed on focus', {
        selectedProjectId,
        activeThreadId: activeThread?.id,
      });
    };

    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    return () => {
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
    };
  }, []);
}
