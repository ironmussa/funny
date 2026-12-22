/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: application
 *
 * Where the text a thread's agent acts on came from. A thread an agent started
 * (`agent-spawn`) works on a prompt its parent wrote, and a fork goes on with
 * its source's conversation, so the tools that act as the thread's owner are
 * decided for the whole line of threads, not for the last one: a refused thread
 * must not get them by starting a child that asks for it.
 *
 * A thread the owner started by hand is the start of a line, whatever its
 * `parentThreadId` says.
 */

import { and, eq, inArray } from 'drizzle-orm';

import { db } from '../db/index.js';
import { threads, threadShares } from '../db/schema.js';

/** The threads before this one whose text reached it. */
export interface ThreadLineage {
  /** Their ids, nearest first; the thread itself is not in it. */
  ancestorIds: readonly string[];
  /** Their `source`s. */
  sources: readonly string[];
  /** False when one of them is gone (or is another user's): where the text came from is unknown. */
  complete: boolean;
}

/** The lineage of a thread its owner started. */
export const OWN_LINEAGE: ThreadLineage = { ancestorIds: [], sources: [], complete: true };

export const LINEAGE_UNKNOWN =
  'the thread this one came from no longer exists, so funny cannot tell whose text it works on. Do it from a thread you start yourself';

/** Sources whose text comes from the thread's parent. */
const INHERITING_SOURCES: ReadonlySet<string> = new Set(['agent-spawn', 'fork']);

/** A longer line reads as unknown: nothing legitimate is this deep. */
const MAX_DEPTH = 50;

const lineColumns = {
  id: threads.id,
  userId: threads.userId,
  source: threads.source,
  parentThreadId: threads.parentThreadId,
};

interface LineRow {
  id: string;
  userId: string;
  source: string;
  parentThreadId: string | null;
}

async function lineRow(threadId: string): Promise<LineRow | null> {
  const [row] = await db.select(lineColumns).from(threads).where(eq(threads.id, threadId));
  return row ?? null;
}

/** The lineage of a stored thread. One that does not exist has an unknown lineage. */
export async function threadLineage(threadId: string): Promise<ThreadLineage> {
  const ancestorIds: string[] = [];
  const sources: string[] = [];
  let current: LineRow | null = await lineRow(threadId);
  const ownerId = current?.userId;
  while (current && current.userId === ownerId && ancestorIds.length < MAX_DEPTH) {
    if (!INHERITING_SOURCES.has(current.source)) return { ancestorIds, sources, complete: true };
    current = current.parentThreadId ? await lineRow(current.parentThreadId) : null;
    if (current) {
      ancestorIds.push(current.id);
      sources.push(current.source);
    }
  }
  return { ancestorIds, sources, complete: false };
}

/** Whether someone was given steer access to the thread, or to one its text came from. */
export async function lineHasSteerShare(threadId: string): Promise<boolean> {
  const { ancestorIds } = await threadLineage(threadId);
  const rows = await db
    .select({ id: threadShares.threadId })
    .from(threadShares)
    .where(
      and(
        inArray(threadShares.threadId, [threadId, ...ancestorIds]),
        eq(threadShares.level, 'steer'),
      ),
    )
    .limit(1);
  return rows.length > 0;
}
