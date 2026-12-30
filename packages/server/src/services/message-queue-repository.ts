/**
 * Message queue CRUD backed by the server's database.
 */

import type { QueuedMessage } from '@funny/shared';
import { threadMessageDeliverySchema } from '@funny/shared/contracts/thread-messages';
import { parseStoredJson } from '@funny/shared/json-validation';
import { and, asc, desc, eq, exists, inArray, notExists, or, sql } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { z } from 'zod';

import { db, dbAll, dbGet, dbRun } from '../db/index.js';
import { messageQueue, threads } from '../db/schema.js';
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
  /** `wake`: funny queued it for the agent. */
  origin: string | null;
  sortOrder: number;
  /** 1 when the owner sends it now: it leaves first, even while the queue is paused. */
  sendNow: number;
  createdAt: string;
}

/** The first message of a queue, and whether the owner paused that queue. */
export type QueueHead = QueueEntry & { queuePaused: boolean };

/** The order messages leave the queue in: one sent now first. */
const LEAVING_ORDER = [desc(messageQueue.sendNow), asc(messageQueue.sortOrder)] as const;

/** How many images a stored `images` JSON array holds (0 when absent or unreadable). */
function countStoredImages(images: string | null): number {
  if (!images) return 0;
  const parsed = parseStoredJson(z.array(z.unknown()), images, 'queued message images');
  return parsed.ok ? parsed.value.length : 0;
}

/** Who queued a message nobody typed, for the browser; empty for a person's. */
function queuedOrigin(entry: QueueEntry): Pick<QueuedMessage, 'origin' | 'fromThreadId'> {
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

/**
 * The browser's view of a queued message: its image count instead of the
 * images' data, and none of the runner-only fields (tools, file references).
 */
export function toQueuedMessage(entry: QueueEntry): QueuedMessage {
  const message: QueuedMessage = {
    id: entry.id,
    threadId: entry.threadId,
    content: entry.content,
    ...queuedOrigin(entry),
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
    origin?: string;
    /** The place and the mark of a message put back after its start failed. */
    sortOrder?: number;
    sendNow?: number;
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
    origin: entry.origin === 'wake' ? 'wake' : null,
    // The runner's values, sent back as it got them; checked, since it is another machine.
    sortOrder: Number.isSafeInteger(entry.sortOrder) ? Number(entry.sortOrder) : maxOrder + 1,
    sendNow: entry.sendNow === 1 ? 1 : 0,
    createdAt: new Date().toISOString(),
  };

  await dbRun(db.insert(messageQueue).values(row));
  log.info('Message queued', { namespace: 'queue', threadId, messageId: row.id });
  return row;
}

export async function peek(threadId: string): Promise<QueueHead | null> {
  const row = await dbGet<{ entry: QueueEntry; queuePaused: number }>(
    db
      .select({ entry: messageQueue, queuePaused: threads.queuePaused })
      .from(messageQueue)
      .innerJoin(threads, eq(threads.id, messageQueue.threadId))
      .where(eq(messageQueue.threadId, threadId))
      .orderBy(...LEAVING_ORDER)
      .limit(1),
  );
  return row ? { ...row.entry, queuePaused: row.queuePaused === 1 } : null;
}

/** The thread's queue is not paused, checked in the statement that takes a message. */
const queueRuns = (threadId: string) =>
  exists(
    db
      .select({ id: threads.id })
      .from(threads)
      .where(and(eq(threads.id, threadId), eq(threads.queuePaused, 0))),
  );

const hasQueued = (threadId: string) =>
  db.select({ id: messageQueue.id }).from(messageQueue).where(eq(messageQueue.threadId, threadId));

/** A pause is about the messages it holds: once the queue is empty, it ends. */
async function endPauseWhenEmpty(threadId: string): Promise<void> {
  await dbRun(
    db
      .update(threads)
      .set({ queuePaused: 0 })
      .where(
        and(eq(threads.id, threadId), eq(threads.queuePaused, 1), notExists(hasQueued(threadId))),
      ),
  );
}

/**
 * Take the first message of the thread's queue. The row is deleted and read
 * in one statement (`DELETE … RETURNING`): the message delivered is the one
 * stored at that moment, so an edit or a cancel either lands before it or
 * finds the message gone and says so. Another writer that removed the head
 * first makes this one look at the next, until the queue is empty: every
 * miss means a row left the queue, so the loop ends, and it never answers
 * "empty" while a message is still queued.
 *
 * A paused queue gives only a message sent now. The pause is checked in the
 * same statement, so one that lands first holds the message.
 */
export async function dequeue(threadId: string): Promise<QueueEntry | null> {
  for (;;) {
    const head = await peek(threadId);
    if (!head || (head.queuePaused && head.sendNow !== 1)) return null;
    const [row] = await db
      .delete(messageQueue)
      .where(
        and(eq(messageQueue.id, head.id), or(eq(messageQueue.sendNow, 1), queueRuns(threadId))),
      )
      .returning();
    if (row) {
      await endPauseWhenEmpty(threadId);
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
  await endPauseWhenEmpty(threadId);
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
      .orderBy(...LEAVING_ORDER),
  );
}

/** Pause the thread's queue; false when nothing is queued, since there is nothing to hold. */
export async function pause(threadId: string): Promise<boolean> {
  const changed = await db
    .update(threads)
    .set({ queuePaused: 1 })
    .where(and(eq(threads.id, threadId), exists(hasQueued(threadId))))
    .returning({ id: threads.id });
  if (changed.length > 0) log.info('Message queue paused', { namespace: 'queue', threadId });
  return changed.length > 0;
}

/** Let the thread's queue go on. The runner sends its next message (`POST /:id/queue/run`). */
export async function resume(threadId: string): Promise<void> {
  await dbRun(db.update(threads).set({ queuePaused: 0 }).where(eq(threads.id, threadId)));
  log.info('Message queue resumed', { namespace: 'queue', threadId });
}

/** Make a queued message leave first, even while the queue is paused; false when it is gone. */
export async function markSendNow(messageId: string, threadId: string): Promise<boolean> {
  const marked = await db
    .update(messageQueue)
    .set({ sendNow: 1 })
    .where(and(eq(messageQueue.id, messageId), eq(messageQueue.threadId, threadId)))
    .returning({ id: messageQueue.id });
  return marked.length > 0;
}

/**
 * Put the thread's queue in the order of `messageIds`. Messages it does not
 * name (queued meanwhile) stay after them, and ids no longer queued are
 * ignored. One statement, so no reader sees half of the new order.
 */
export async function reorder(threadId: string, messageIds: readonly string[]): Promise<void> {
  const current = (await listQueue(threadId)).map((entry) => entry.id);
  const named = [...new Set(messageIds)].filter((id) => current.includes(id));
  const order = [...named, ...current.filter((id) => !named.includes(id))];
  if (order.length < 2) return;
  const places = order.map((id, index) => sql`WHEN ${id} THEN ${sql.raw(String(index))}`);
  await dbRun(
    db
      .update(messageQueue)
      .set({ sortOrder: sql`CASE ${messageQueue.id} ${sql.join(places, sql` `)} END` })
      .where(and(eq(messageQueue.threadId, threadId), inArray(messageQueue.id, order))),
  );
  log.info('Message queue reordered', { namespace: 'queue', threadId, count: order.length });
}

/** Remove every queued message of the thread; how many there were. */
export async function clear(threadId: string): Promise<number> {
  const removed = await db
    .delete(messageQueue)
    .where(eq(messageQueue.threadId, threadId))
    .returning({ id: messageQueue.id });
  await endPauseWhenEmpty(threadId);
  log.info('Message queue cleared', { namespace: 'queue', threadId, count: removed.length });
  return removed.length;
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
