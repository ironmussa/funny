/**
 * Messages between two threads of one owner (openspec thread-to-thread-messages):
 * the states, the limits and the inputs of the owner's `threadMessages` procedures.
 * Browser-safe.
 */
import { z } from 'zod';

import type { FollowUpMode } from '../primitives.js';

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

/**
 * How a message reaches a receiver whose turn is open (openspec
 * thread-message-steer): the follow-up modes of the owner's own messages. Any
 * other than `queue` only between a thread and one it spawned.
 */
export const THREAD_MESSAGE_MODES = [
  'queue',
  'steer',
  'interrupt',
] as const satisfies readonly FollowUpMode[];

export type ThreadMessageMode = (typeof THREAD_MESSAGE_MODES)[number];

/**
 * Why a message waits in the receiver's queue: a turn is open; its agent is
 * starting; it waits on a question, a plan or a permission; a background
 * command holds the thread; its deep thinking must not be cut; its live turn
 * could not take the message; no sandbox machine is free.
 */
export const THREAD_MESSAGE_QUEUE_REASONS = [
  'turn',
  'starting',
  'waiting',
  'command',
  'thinking',
  'unsupported',
  'sandbox',
] as const;

export type ThreadMessageQueueReason = (typeof THREAD_MESSAGE_QUEUE_REASONS)[number];

/** What a delivered message did in the receiving thread. */
export const threadMessageOutcomeSchema = z.discriminatedUnion('kind', [
  /** The agent was idle: its turn started with the message. */
  z.object({ kind: z.literal('started') }),
  /** The open turn was redirected with it. */
  z.object({ kind: z.literal('steered') }),
  /** The open turn was cut, and the next one started with it. */
  z.object({ kind: z.literal('interrupted') }),
  /** It waits in the queue; a runner from before the reasons gives none. */
  z.object({
    kind: z.literal('queued'),
    reason: z.enum(THREAD_MESSAGE_QUEUE_REASONS).optional().catch(undefined),
    /** Its id in the queue, for `funny_remove_queued_message`; the server adds it. */
    messageId: z.string().optional(),
  }),
]);

export type ThreadMessageOutcome = z.infer<typeof threadMessageOutcomeSchema>;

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
  /** Absent: `queue`. A runner from before the modes drops it, and queues. */
  mode: z.enum(THREAD_MESSAGE_MODES).optional(),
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
