import { useEffect } from 'react';

import { fetchForThread, fetchProjectStatus } from '@/data/git/actions';
import { isProjectRootShown } from '@/data/git/scopes';
import { createClientLogger } from '@/lib/client-logger';
import { focusedThreadId } from '@/lib/thread-focus';
import { useProjectStore } from '@/stores/project-store';
import { useReviewPaneStore } from '@/stores/review-pane-store';

const log = createClientLogger('refresh-on-focus');

/** A tab that becomes visible also gets the focus: one refresh for both. */
const SAME_RETURN_MS = 1_000;

/**
 * Refreshes git state whenever the tab becomes visible or the window gets the
 * focus: with funny and an editor side by side the tab is never hidden. This
 * catches external changes the runner did not report.
 *
 * Only refreshes the surfaces the user is actually looking at — the focused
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
      const threadId = focusedThreadId();

      if (selectedProjectId && isProjectRootShown(selectedProjectId)) {
        fetchProjectStatus(selectedProjectId, true);
      }

      if (threadId) {
        fetchForThread(threadId, true);
        // Triggers useAutoRefreshDiff in ReviewPane to re-fetch the diff.
        useReviewPaneStore.getState().notifyDirty(threadId);
      }

      log.debug('refreshed on focus', {
        selectedProjectId,
        focusedThreadId: threadId,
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
