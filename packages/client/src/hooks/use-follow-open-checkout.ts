import type { Thread } from '@funny/shared';
import { useEffect } from 'react';

import { fetchForThread } from '@/data/git-status/actions';
import { useOpenThreadGitStatus } from '@/data/git-status/hooks';
import { gitApi } from '@/lib/api/git';
import { EVERY_GIT_HISTORY, subscribeGitHistoryChanged } from '@/lib/git-history-invalidation';
import { canFollowCheckout, isWorktreeMissing } from '@/lib/thread-variant';
import { setVisibleInterval } from '@/lib/visible-interval';
import { useAuthStore } from '@/stores/auth-store';
import { useReviewPaneStore } from '@/stores/review-pane-store';

/** How often the lease is renewed; the runner ends it after three times this. */
export const FOLLOW_RENEW_MS = 30_000;

/**
 * While the thread's conversation is on screen, ask its runner to report the
 * changes made to its checkout, by anyone and with no agent running (openspec
 * `follow-open-checkout`). A hidden tab stops renewing; showing it renews at
 * once. A failed request is not reported: the poll of Changes and History
 * covers for it, and the next renewal tries again.
 */
export function useFollowOpenCheckout(thread: Thread | null | undefined): void {
  const selfUserId = useAuthStore((s) => s.user?.id ?? null);
  const status = useOpenThreadGitStatus(thread?.id);
  const follows = canFollowCheckout(thread, selfUserId) && !isWorktreeMissing(thread, status);
  const threadId = follows ? thread?.id : undefined;
  const worktreePath = thread?.worktreePath;

  useEffect(() => {
    if (!threadId) return;
    const viewerId = crypto.randomUUID();
    const renew = () => void gitApi.followCheckout(threadId, viewerId, true);
    if (document.visibilityState !== 'hidden') renew();
    const stopRenewing = setVisibleInterval(renew, FOLLOW_RENEW_MS);
    // The connection or the runner came back. A restarted runner has no lease,
    // and nobody told us what changed meanwhile.
    const unsubscribe = subscribeGitHistoryChanged((key) => {
      if (key !== EVERY_GIT_HISTORY) return;
      renew();
      void fetchForThread(threadId, true);
      useReviewPaneStore.getState().notifyDirty(threadId);
    });
    return () => {
      stopRenewing();
      unsubscribe();
      void gitApi.followCheckout(threadId, viewerId, false);
    };
    // The runner reads the path itself: a thread moved to a worktree renews at once.
  }, [threadId, worktreePath]);
}
