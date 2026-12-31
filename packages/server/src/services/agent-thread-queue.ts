/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * An agent removes one message from the follow-up queue of a thread of its
 * owner (`funny_remove_queued_message`, data operation
 * `data:remove_queued_message`).
 *
 * `agent-thread-target.ts` decides which thread it may be. The message is
 * deleted and read in one statement, so one the runner took first is not
 * reported as removed, and the answer carries its text so that it is not lost.
 * The thread's viewers are told like after the owner's own change.
 */

import { countStoredImages } from '@funny/shared/queued-message';
import { err, ok, type Result } from 'neverthrow';

import { log } from '../lib/logger.js';
import {
  agentThreadTargetDeps,
  loadAgentThreadTarget,
  type AgentThreadError,
  type AgentThreadRequest,
  type AgentThreadTargetDeps,
  type AgentThreadWords,
} from './agent-thread-target.js';
import { announceQueue } from './message-queue-events.js';
import * as messageQueueRepo from './message-queue-repository.js';
import type { BrowserEventSink } from './runner-ports.js';

const QUEUE_TOOL_WORDS: AgentThreadWords = {
  tools: 'The queue tool',
  factoryThread: "A thread the factory started cannot change its owner's queues.",
  steerShared:
    'This thread is shared for steering, so its agent cannot remove queued messages. Use the queue above the composer.',
  change: 'remove its queued messages',
};

export interface RemoveQueuedMessageRequest extends AgentThreadRequest {
  messageId: string;
}

export interface QueuedMessageRemoved {
  threadId: string;
  title: string;
  content: string;
  imageCount: number;
  /** How many messages are still queued. */
  queuedCount: number;
}

export function createAgentThreadQueue(
  deps: AgentThreadTargetDeps & { browserEvents: () => BrowserEventSink | undefined },
) {
  return async function removeQueuedMessage(
    input: RemoveQueuedMessageRequest,
  ): Promise<Result<QueuedMessageRemoved, AgentThreadError>> {
    const messageId = input.messageId.trim();
    if (!messageId) return err({ kind: 'invalid', message: 'Give the id of a queued message.' });
    const loaded = await loadAgentThreadTarget(deps, input, QUEUE_TOOL_WORDS);
    if (loaded.isErr()) return err(loaded.error);
    const { sender, target } = loaded.value;

    const removed = await messageQueueRepo.remove(messageId, target.id);
    if (!removed) {
      return err({
        kind: 'not-found',
        message:
          `Message ${messageId} is not in the queue of thread ${target.id}: ` +
          'it was already sent to the agent or removed, or the id is wrong.',
      });
    }
    const { queuedCount } = await announceQueue(deps.browserEvents(), target.id);
    log.info('Queued message removed by an agent', {
      namespace: 'agent-thread-queue',
      fromThreadId: sender.id,
      threadId: target.id,
      messageId,
    });
    return ok({
      threadId: target.id,
      title: target.title,
      content: removed.content,
      imageCount: countStoredImages(removed.images),
      queuedCount,
    });
  };
}

let browserEvents: BrowserEventSink | undefined;

/** Give the queue tool the server's browser events, at start. */
export function configureAgentThreadQueue(deps: { browserEvents?: BrowserEventSink }): void {
  browserEvents = deps.browserEvents;
}

/** The process's queue tool, on the server's database and browser events. */
export const removeQueuedMessageForAgent = createAgentThreadQueue({
  ...agentThreadTargetDeps,
  browserEvents: () => browserEvents,
});
