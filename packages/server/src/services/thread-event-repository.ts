/**
 * Thread event persistence backed by the server's database.
 */

import type { JsonObject } from '@bufbuild/protobuf';
import { RUNNER_AGENT_EVENT_TYPE_PATTERN } from '@funny/shared';
import { and, desc, eq, notLike } from 'drizzle-orm';

import { db } from '../db/index.js';
import { threadEvents } from '../db/schema.js';
import { log } from '../lib/logger.js';

export interface ThreadEvent {
  id?: string;
  threadId: string;
  type: string;
  /** The event's payload as the runner sent it (a protobuf `Struct`), stored as JSON. */
  data: JsonObject;
  timestamp?: number;
}

async function createThreadEvent(event: ThreadEvent): Promise<void> {
  try {
    const eventId = event.id || crypto.randomUUID();
    const createdAt = event.timestamp
      ? new Date(event.timestamp).toISOString()
      : new Date().toISOString();

    await db.insert(threadEvents).values({
      id: eventId,
      threadId: event.threadId,
      eventType: event.type,
      data: JSON.stringify(event.data),
      createdAt,
    });
  } catch (error) {
    log.error('Failed to persist event', {
      namespace: 'thread-event',
      error,
      event,
    });
  }
}

export async function saveThreadEvent(
  threadId: string,
  type: string,
  data: JsonObject,
  /** Same id as the live broadcast, so a reload does not show the event twice. */
  id?: string,
): Promise<void> {
  return createThreadEvent({ threadId, type, data, id });
}

/**
 * A thread's timeline events, newest first: every stored event but the
 * runner's agent events (`isRunnerAgentEventType`), which no timeline shows and
 * which were most of a long thread's rows.
 */
export async function getTimelineThreadEvents(threadId: string): Promise<ThreadEvent[]> {
  try {
    const rows = await db
      .select()
      .from(threadEvents)
      .where(
        and(
          eq(threadEvents.threadId, threadId),
          notLike(threadEvents.eventType, RUNNER_AGENT_EVENT_TYPE_PATTERN),
        ),
      )
      .orderBy(desc(threadEvents.createdAt));

    return rows.map((row) => ({
      id: row.id,
      threadId: row.threadId,
      type: row.eventType,
      data: JSON.parse(row.data),
      createdAt: row.createdAt,
    }));
  } catch (error) {
    log.error('Failed to retrieve events', { namespace: 'thread-event', error, threadId });
    return [];
  }
}
