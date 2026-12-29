import { gitApi } from '@/lib/api/git';
import { isWorktreeMissing } from '@/lib/diff-load-errors';

import { fetchForThread } from './actions';

/**
 * One viewer's request that the thread's runner reports the changes made to its
 * checkout (openspec `follow-open-checkout`). It is a lease: `renew` starts it
 * or keeps it, `end` gives it back. A failure is not reported; the next renewal
 * tries again.
 *
 * Except once the runner says the thread's worktree is gone: every renewal would
 * be refused the same way, so they stop. The thread's status is asked again,
 * which tells the views the worktree is missing, and later that it was restored.
 * `retry` asks anyway, for when the runner may answer something else.
 */
export function followCheckout(threadId: string) {
  const viewerId = crypto.randomUUID();
  let gone = false;
  const renew = async () => {
    if (gone) return;
    const result = await gitApi.followCheckout(threadId, viewerId, true);
    if (gone || result.isOk() || !isWorktreeMissing(result.error)) return;
    gone = true;
    await fetchForThread(threadId, true);
  };
  return {
    renew: () => void renew(),
    retry: () => {
      gone = false;
      void renew();
    },
    end: () => {
      if (!gone) void gitApi.followCheckout(threadId, viewerId, false);
    },
  };
}
