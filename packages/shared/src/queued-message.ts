/**
 * What a stored queue row (`message_queue`) says about its message, for the
 * browser's view (server) and an agent's read of the queue (runner). Pure.
 */
import { z } from 'zod';

import { threadMessageDeliverySchema } from './contracts/thread-messages.js';
import { parseStoredJson } from './json-validation.js';
import type { QueuedMessage } from './types.js';

/** How many images a stored `images` JSON array holds (0 when absent or unreadable). */
export function countStoredImages(images: string | null | undefined): number {
  if (!images) return 0;
  const parsed = parseStoredJson(z.array(z.unknown()), images, 'queued message images');
  return parsed.ok ? parsed.value.length : 0;
}

/** Who queued a message nobody typed; empty for a person's. */
export function queuedOrigin(entry: {
  threadMessage?: string | null;
  origin?: string | null;
}): Pick<QueuedMessage, 'origin' | 'fromThreadId'> {
  if (entry.threadMessage) {
    const parsed = parseStoredJson(
      threadMessageDeliverySchema,
      entry.threadMessage,
      'queued thread message',
    );
    if (!parsed.ok) return { origin: 'thread' };
    if (parsed.value.source === 'factory') return { origin: 'factory' };
    return { origin: 'thread', fromThreadId: parsed.value.fromThreadId };
  }
  return entry.origin === 'wake' ? { origin: 'wake' } : {};
}
