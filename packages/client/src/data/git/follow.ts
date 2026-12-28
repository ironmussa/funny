import { gitApi } from '@/lib/api/git';

/**
 * One viewer's request that the thread's runner reports the changes made to its
 * checkout (openspec `follow-open-checkout`). It is a lease: `renew` starts it
 * or keeps it, `end` gives it back. A failure is not reported; the next renewal
 * tries again.
 */
export function followCheckout(threadId: string) {
  const viewerId = crypto.randomUUID();
  return {
    renew: () => void gitApi.followCheckout(threadId, viewerId, true),
    end: () => void gitApi.followCheckout(threadId, viewerId, false),
  };
}
