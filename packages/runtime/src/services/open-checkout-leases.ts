/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * Which threads are open on someone's screen (openspec `follow-open-checkout`,
 * D1). Each mounted conversation is a viewer with a lease it renews; a thread
 * is followed from its first viewer until the last one closes or stops
 * renewing. In memory: after a runner restart the next renewal starts it again.
 */

import {
  followOpenThread,
  unfollowOpenThread,
  type FollowedCheckout,
  type OpenCheckout,
} from './git-watcher-service.js';
import { shutdownManager, ShutdownPhase } from './shutdown-manager.js';

/** Three renewals of the client (`FOLLOW_RENEW_MS`, 30 s). */
export const LEASE_MS = 90_000;
const SWEEP_MS = 15_000;

interface OpenThread {
  projectId: string;
  /** When each viewer's lease ends. */
  viewers: Map<string, number>;
}

const openThreads = new Map<string, OpenThread>();
let sweeper: ReturnType<typeof setInterval> | null = null;

/** Start or renew a viewer's lease on a thread's checkout. */
export async function openCheckout(
  checkout: OpenCheckout,
  viewerId: string,
): Promise<FollowedCheckout> {
  const open = openThreads.get(checkout.threadId) ?? {
    projectId: checkout.projectId,
    viewers: new Map(),
  };
  open.viewers.set(viewerId, Date.now() + LEASE_MS);
  openThreads.set(checkout.threadId, open);
  sweeper ??= startSweeper();
  // On every renewal too: a watch that could not start may start now.
  return followOpenThread(checkout);
}

/** End a viewer's lease. */
export function closeCheckout(threadId: string, viewerId: string): void {
  const open = openThreads.get(threadId);
  if (!open?.viewers.delete(viewerId)) return;
  endIfUnseen(threadId, open);
}

/** End the leases nobody renewed. */
export function sweepLeases(now = Date.now()): void {
  for (const [threadId, open] of openThreads) {
    for (const [viewerId, endsAt] of open.viewers) {
      if (endsAt <= now) open.viewers.delete(viewerId);
    }
    endIfUnseen(threadId, open);
  }
}

function endIfUnseen(threadId: string, open: OpenThread): void {
  if (open.viewers.size > 0) return;
  openThreads.delete(threadId);
  unfollowOpenThread(open.projectId, threadId);
  if (openThreads.size === 0) stopSweeper();
}

function startSweeper(): ReturnType<typeof setInterval> {
  const timer = setInterval(() => sweepLeases(), SWEEP_MS);
  timer.unref?.();
  return timer;
}

function stopSweeper(): void {
  if (sweeper) clearInterval(sweeper);
  sweeper = null;
}

shutdownManager.register('open-checkout-leases', () => stopSweeper(), ShutdownPhase.SERVICES);
