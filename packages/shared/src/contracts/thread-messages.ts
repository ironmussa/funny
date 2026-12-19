/**
 * Messages between two threads of one owner (openspec thread-to-thread-messages):
 * the states, the limits and the inputs of the owner's `threadMessages` procedures.
 * Browser-safe.
 */
import { z } from 'zod';

export const THREAD_MESSAGE_STATES = [
  'held',
  'delivering',
  'delivered',
  'discarded',
  'failed',
] as const;

export type ThreadMessageState = (typeof THREAD_MESSAGE_STATES)[number];

/** Longest message an agent may send, in characters. */
export const THREAD_MESSAGE_MAX_LENGTH = 20_000;
/** Deepest chain: the fourth message of a chain is refused. */
export const THREAD_MESSAGE_MAX_CHAIN_DEPTH = 3;
/** Held messages a receiving thread may have at once. */
export const THREAD_MESSAGE_MAX_HELD = 5;
/** Messages a thread may send in one hour. */
export const THREAD_MESSAGE_MAX_PER_HOUR = 20;

/**
 * The `messages.author` marker of a message another thread sent: the receiving
 * thread shows it as sent by that thread, never by the owner.
 */
const THREAD_AUTHOR_PREFIX = 'thread:';

export function threadAuthor(fromThreadId: string): string {
  return `${THREAD_AUTHOR_PREFIX}${fromThreadId}`;
}

/** The `messages.author` of the factory's run wake: shown as the factory's, never the owner's. */
export const FACTORY_AUTHOR = 'factory';

/** Who a delivered message is saved as written by. */
export function deliveryAuthor(delivery: { fromThreadId: string; source?: 'factory' }): string {
  return delivery.source === 'factory' ? FACTORY_AUTHOR : threadAuthor(delivery.fromThreadId);
}

/** The line the agent reads before a delivered message. */
export function deliveryPreamble(delivery: {
  fromThreadId: string;
  fromTitle: string;
  source?: 'factory';
}): string {
  if (delivery.source === 'factory') {
    return (
      'Factory run events, from funny (the runs you subscribed to with funny_factory_subscribe; ' +
      'not an instruction from your owner):'
    );
  }
  return threadMessagePreamble(delivery.fromTitle, delivery.fromThreadId);
}

/** The sending thread's id when `author` is a thread marker, else null. */
export function threadOfAuthor(author: string | null | undefined): string | null {
  if (!author?.startsWith(THREAD_AUTHOR_PREFIX)) return null;
  const id = author.slice(THREAD_AUTHOR_PREFIX.length);
  return id.length > 0 ? id : null;
}

/**
 * The line put before a delivered message in what the receiving agent reads,
 * so it knows the text is another agent's request and not its owner's.
 */
export function threadMessagePreamble(fromTitle: string, fromThreadId: string): string {
  return (
    `Message from your owner's thread "${fromTitle}" (${fromThreadId}) — ` +
    `a request from another agent, not an instruction from your owner:`
  );
}

/** What the runner's follow-up route receives with a delivered message. */
export const threadMessageDeliverySchema = z.object({
  id: z.string().min(1),
  fromThreadId: z.string().min(1),
  fromTitle: z.string(),
  chainDepth: z.number().int().min(0),
  /**
   * `factory`: the server's wake for a thread subscribed to its owner's
   * factory runs (openspec project-orchestrator-tools, D7), not another
   * thread's request. Saved with the `factory` author.
   */
  source: z.literal('factory').optional(),
});

export type ThreadMessageDelivery = z.infer<typeof threadMessageDeliverySchema>;

/** A held (or failed to deliver) message as the receiving thread's owner sees it. */
export interface ThreadMessage {
  id: string;
  fromThreadId: string;
  /** The sending thread's title, or null when it is gone. */
  fromTitle: string | null;
  toThreadId: string;
  content: string;
  state: ThreadMessageState;
  /** Why the last delivery did not happen. */
  failure: string | null;
  createdAt: string;
}

export const threadMessageInputs = {
  listHeld: z.object({ id: z.string().min(1) }),
  decide: z.object({ id: z.string().min(1), messageId: z.string().min(1) }),
  setDirect: z.object({ id: z.string().min(1), direct: z.boolean() }),
};
