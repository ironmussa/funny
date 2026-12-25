/**
 * Message queue CRUD backed by the server's database.
 */

import type { QueuedMessage } from '@funny/shared';
import { parseStoredJson } from '@funny/shared/json-validation';
import { and, asc, eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { z } from 'zod';

import { db, dbAll, dbGet, dbRun } from '../db/index.js';
import { messageQueue } from '../db/schema.js';
import { log } from '../lib/logger.js';

export interface QueueEntry {
  id: string;
  threadId: string;
  content: string;
  provider: string | null;
  model: string | null;
  permissionMode: string | null;
  images: string | null;
  allowedTools: string | null;
  disallowedTools: string | null;
  fileReferences: string | null;
  threadMessage: string | null;
  sortOrder: number;
  createdAt: string;
}

/** How many images a stored `images` JSON array holds (0 when absent or unreadable). */
function countStoredImages(images: string | null): number {
  if (!images) return 0;
  const parsed = parseStoredJson(z.array(z.unknown()), images, 'queued message images');
  return parsed.ok ? parsed.value.length : 0;
}

/**
 * The browser's view of a queued message: its image count instead of the
 * images' data, and none of the runner-only fields (tools, file references).
 */
export function toQueuedMessage(entry: QueueEntry): QueuedMessage {
  const message: QueuedMessage = {
    id: entry.id,
    threadId: entry.threadId,
    content: entry.content,
    sortOrder: entry.sortOrder,
    createdAt: entry.createdAt,
  };
  if (entry.provider) message.provider = entry.provider;
  if (entry.model) message.model = entry.model;
  if (entry.permissionMode) message.permissionMode = entry.permissionMode;
  const imageCount = countStoredImages(entry.images);
  if (imageCount > 0) message.imageCount = imageCount;
  return message;
}

export async function enqueue(
  threadId: string,
  entry: {
    content: string;
    provider?: string;
    model?: string;
    permissionMode?: string;
    images?: string;
    allowedTools?: string;
    disallowedTools?: string;
    fileReferences?: string;
    /** A message from another thread (`ThreadMessageDelivery` JSON). */
    threadMessage?: string;
  },
): Promise<QueueEntry> {
  const existing = await dbAll(
    db.select().from(messageQueue).where(eq(messageQueue.threadId, threadId)),
  );
  const maxOrder = existing.length > 0 ? Math.max(...existing.map((e: any) => e.sortOrder)) : -1;

  const row: QueueEntry = {
    id: nanoid(),
    threadId,
    content: entry.content,
    provider: entry.provider ?? null,
    model: entry.model ?? null,
    permissionMode: entry.permissionMode ?? null,
    images: entry.images ?? null,
    allowedTools: entry.allowedTools ?? null,
    disallowedTools: entry.disallowedTools ?? null,
    fileReferences: entry.fileReferences ?? null,
    threadMessage: entry.threadMessage ?? null,
    sortOrder: maxOrder + 1,
    createdAt: new Date().toISOString(),
  };

  await dbRun(db.insert(messageQueue).values(row));
  log.info('Message queued', { namespace: 'queue', threadId, messageId: row.id });
  return row;
}

export async function peek(threadId: string): Promise<QueueEntry | null> {
  const row = await dbGet<QueueEntry>(
    db
      .select()
      .from(messageQueue)
      .where(eq(messageQueue.threadId, threadId))
      .orderBy(asc(messageQueue.sortOrder))
      .limit(1),
  );
  return row ?? null;
}

/**
 * Take the first message of the thread's queue. The row is deleted and read
 * in one statement (`DELETE … RETURNING`): the message delivered is the one
 * stored at that moment, so an edit or a cancel either lands before it or
 * finds the message gone and says so. Another writer that removed the head
 * first makes this one look at the next, until the queue is empty: every
 * miss means a row left the queue, so the loop ends, and it never answers
 * "empty" while a message is still queued.
 */
export async function dequeue(threadId: string): Promise<QueueEntry | null> {
  for (;;) {
    const head = await peek(threadId);
    if (!head) return null;
    const [row] = await db.delete(messageQueue).where(eq(messageQueue.id, head.id)).returning();
    if (row) {
      log.info('Message dequeued', { namespace: 'queue', threadId, messageId: row.id });
      return row;
    }
  }
}

/** Remove a queued message of the thread; false when it is not queued (any more). */
export async function cancel(messageId: string, threadId: string): Promise<boolean> {
  const removed = await db
    .delete(messageQueue)
    .where(and(eq(messageQueue.id, messageId), eq(messageQueue.threadId, threadId)))
    .returning({ id: messageQueue.id });
  if (removed.length === 0) return false;
  log.info('Queued message cancelled', { namespace: 'queue', messageId });
  return true;
}

/** Change a queued message of the thread; null when it is not queued (any more). */
export async function update(
  messageId: string,
  threadId: string,
  content: string,
): Promise<QueueEntry | null> {
  const [row] = await db
    .update(messageQueue)
    .set({ content })
    .where(and(eq(messageQueue.id, messageId), eq(messageQueue.threadId, threadId)))
    .returning();
  if (!row) return null;
  log.info('Queued message updated', { namespace: 'queue', messageId });
  return row;
}

export async function listQueue(threadId: string): Promise<QueueEntry[]> {
  return dbAll<QueueEntry>(
    db
      .select()
      .from(messageQueue)
      .where(eq(messageQueue.threadId, threadId))
      .orderBy(asc(messageQueue.sortOrder)),
  );
}

/** The stored images of a queued message of the thread; null when it has none or is not queued. */
export async function queuedImages(threadId: string, messageId: string): Promise<string | null> {
  const row = await dbGet<{ images: string | null }>(
    db
      .select({ images: messageQueue.images })
      .from(messageQueue)
      .where(and(eq(messageQueue.id, messageId), eq(messageQueue.threadId, threadId))),
  );
  return row?.images ?? null;
}

export async function queueCount(threadId: string): Promise<number> {
  const rows = await dbAll(
    db.select().from(messageQueue).where(eq(messageQueue.threadId, threadId)),
  );
  return rows.length;
}
