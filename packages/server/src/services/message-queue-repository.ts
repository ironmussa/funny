/**
 * Message queue CRUD backed by the server's database.
 */

import type { QueuedMessage } from '@funny/shared';
import { parseStoredJson } from '@funny/shared/json-validation';
import { eq, asc } from 'drizzle-orm';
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

export async function dequeue(threadId: string): Promise<QueueEntry | null> {
  const row = await peek(threadId);
  if (!row) return null;
  await dbRun(db.delete(messageQueue).where(eq(messageQueue.id, row.id)));
  log.info('Message dequeued', { namespace: 'queue', threadId, messageId: row.id });
  return row;
}

export async function cancel(messageId: string, threadId: string): Promise<boolean> {
  const row = await dbGet<QueueEntry>(
    db.select().from(messageQueue).where(eq(messageQueue.id, messageId)),
  );
  if (!row || row.threadId !== threadId) return false;
  await dbRun(db.delete(messageQueue).where(eq(messageQueue.id, messageId)));
  log.info('Queued message cancelled', { namespace: 'queue', messageId });
  return true;
}

export async function update(
  messageId: string,
  threadId: string,
  content: string,
): Promise<QueueEntry | null> {
  const row = await dbGet<QueueEntry>(
    db.select().from(messageQueue).where(eq(messageQueue.id, messageId)),
  );
  if (!row || row.threadId !== threadId) return null;

  await dbRun(db.update(messageQueue).set({ content }).where(eq(messageQueue.id, messageId)));
  log.info('Queued message updated', { namespace: 'queue', messageId });
  return { ...row, content };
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

export async function queueCount(threadId: string): Promise<number> {
  const rows = await dbAll(
    db.select().from(messageQueue).where(eq(messageQueue.threadId, threadId)),
  );
  return rows.length;
}
