/**
 * Tells a thread's viewers what its follow-up queue looks like after the owner
 * changed it on the server (paused, resumed, reordered, cleared, a message sent
 * now). The runner announces its own changes (`broadcastQueueUpdate`).
 */

import type { WSQueueUpdateData } from '@funny/shared';
import type { QueueSummary } from '@funny/shared/contracts/threads';

import { peek, queueCount } from './message-queue-repository.js';
import type { BrowserEventSink } from './runner-ports.js';

/** Characters of the next message an event carries, as the runner's events do. */
const NEXT_PREVIEW_LENGTH = 100;

export async function announceQueue(
  browserEvents: BrowserEventSink | undefined,
  threadId: string,
  change: Pick<WSQueueUpdateData, 'reordered'> = {},
): Promise<QueueSummary> {
  const [queuedCount, next] = await Promise.all([queueCount(threadId), peek(threadId)]);
  const summary: QueueSummary = { queuedCount, paused: next?.queuePaused ?? false };
  browserEvents?.toThreadViewers(threadId, {
    type: 'thread:queue_update',
    threadId,
    data: {
      threadId,
      ...summary,
      nextMessage: next?.content.slice(0, NEXT_PREVIEW_LENGTH),
      ...change,
    },
  });
  return summary;
}
