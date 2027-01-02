/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: application
 *
 * Messages from another thread on this runner (openspec thread-to-thread-messages):
 * what the receiving agent reads, and how deep the chain of thread messages
 * that started a thread's current turn is. A turn the owner started has depth
 * 0; one a thread message started has that message's depth, and a message its
 * agent sends goes one deeper. The depth lives in memory: a runner restart
 * resets it, and the server's hourly and held limits still bound a chain.
 */

import {
  threadMessageDeliverySchema,
  deliveryPreamble,
  type ThreadMessageDelivery,
} from '@funny/shared/contracts/thread-messages';
import { parseStoredJson } from '@funny/shared/json-validation';

const depthByThread = new Map<string, number>();

/** A turn starts in `threadId`: started by `delivery`, or by the owner when it is null. */
export function startTurnChain(threadId: string, delivery: ThreadMessageDelivery | null): void {
  if (delivery) depthByThread.set(threadId, delivery.chainDepth);
  else depthByThread.delete(threadId);
}

/**
 * A thread message joined the running turn (a steer): the turn is as deep as
 * the deeper of the two, or two threads could redirect each other forever.
 */
export function deepenTurnChain(threadId: string, delivery: ThreadMessageDelivery): void {
  depthByThread.set(threadId, Math.max(turnChainDepth(threadId), delivery.chainDepth));
}

/** How many thread messages led to the turn running in `threadId` (0: the owner started it). */
export function turnChainDepth(threadId: string): number {
  return depthByThread.get(threadId) ?? 0;
}

/** What the receiving agent reads: who sent it, then the message. */
export function threadMessagePrompt(delivery: ThreadMessageDelivery, content: string): string {
  return `${deliveryPreamble(delivery)}\n\n${content}`;
}

/** The thread message a queued row carries, or null for an ordinary follow-up. */
export function queuedThreadMessage(raw: string | null | undefined): ThreadMessageDelivery | null {
  if (!raw) return null;
  const parsed = parseStoredJson(threadMessageDeliverySchema, raw, 'queued thread message');
  return parsed.ok ? parsed.value : null;
}
