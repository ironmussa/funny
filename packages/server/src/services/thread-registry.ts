/**
 * Thread registry for the central server.
 * Tracks which thread lives on which runner, plus lightweight metadata
 * for routing and listing.
 */

import { DEFAULT_MODEL, DEFAULT_THREAD_MODE } from '@funny/shared/models';
import { and, eq } from 'drizzle-orm';

import { db } from '../db/index.js';
import { threads, runners } from '../db/schema.js';
import { log } from '../lib/logger.js';

/** The id a runner reported belongs to another user's thread. */
export class ThreadIdTakenError extends Error {
  constructor(readonly threadId: string) {
    super(`Thread id ${threadId} belongs to another user`);
    this.name = 'ThreadIdTakenError';
  }
}

export interface ThreadEntry {
  id: string;
  projectId: string | null;
  runnerId: string | null;
  userId: string;
  title: string | null;
  status: string;
  stage: string;
  model: string | null;
  mode: string | null;
  branch: string | null;
  createdAt: string;
  completedAt: string | null;
}

/**
 * Register a thread in the central DB.
 * Called when a thread is created via the server proxy.
 */
export async function registerThread(entry: {
  id: string;
  /** Null at the DB layer for scratch threads (no project). */
  projectId: string | null;
  runnerId: string;
  userId: string;
  title?: string;
  model?: string;
  mode?: string;
  branch?: string;
  isScratch?: boolean;
}): Promise<void> {
  const now = new Date().toISOString();
  const insertRow: typeof threads.$inferInsert = {
    id: entry.id,
    projectId: entry.projectId,
    runnerId: entry.runnerId,
    userId: entry.userId,
    title: entry.title ?? '',
    status: 'idle',
    stage: 'backlog',
    model: entry.model ?? DEFAULT_MODEL,
    mode: entry.mode ?? DEFAULT_THREAD_MODE,
    branch: entry.branch ?? null,
    isScratch: entry.isScratch ? 1 : 0,
    createdAt: now,
    updatedAt: now,
  };

  // Only a row of the same owner is updated: a runner reporting another user's
  // thread id must not take it over (openspec `optimistic-thread-create`).
  const written = await db
    .insert(threads)
    .values(insertRow)
    .onConflictDoUpdate({
      target: [threads.id],
      setWhere: eq(threads.userId, entry.userId),
      set: {
        runnerId: entry.runnerId,
        title: entry.title !== undefined ? entry.title : undefined,
        model: entry.model !== undefined ? entry.model : undefined,
        mode: entry.mode !== undefined ? entry.mode : undefined,
        branch: entry.branch || undefined,
        updatedAt: now,
      },
    })
    .returning({ id: threads.id });
  if (written.length === 0) {
    log.error('Refused to register a thread id owned by another user', {
      namespace: 'thread-registry',
      threadId: entry.id,
      userId: entry.userId,
    });
    throw new ThreadIdTakenError(entry.id);
  }

  log.info('Thread registered', {
    namespace: 'thread-registry',
    threadId: entry.id,
    projectId: entry.projectId,
    runnerId: entry.runnerId,
  });
}

/**
 * Get the runner ID for a thread, scoped to the requesting user.
 * Returns null if the thread has no runner, the runner doesn't belong to the user,
 * or the runner no longer exists.
 */
export async function getRunnerForThread(
  threadId: string,
  userId: string,
): Promise<{ runnerId: string } | null> {
  const rows = await db
    .select({
      runnerId: threads.runnerId,
    })
    .from(threads)
    .innerJoin(runners, eq(runners.id, threads.runnerId))
    .where(and(eq(threads.id, threadId), eq(runners.userId, userId)));

  const row = rows[0];
  if (!row || !row.runnerId) return null;

  return { runnerId: row.runnerId };
}

/**
 * Update thread status (called when runner reports agent status changes).
 */
export async function updateThreadStatus(
  threadId: string,
  status: string,
  stage?: string,
): Promise<void> {
  const now = new Date().toISOString();
  // updated_at moves with every status change: a tab coming back reads what changed by it.
  const updates: Partial<typeof threads.$inferInsert> = { status, updatedAt: now };
  if (stage) updates.stage = stage;
  if (status === 'completed' || status === 'error') {
    updates.completedAt = now;
  }

  await db.update(threads).set(updates).where(eq(threads.id, threadId));
}

/**
 * List threads for a project (lightweight metadata only).
 */
export async function listThreadsForProject(
  projectId: string,
  _userId?: string,
): Promise<ThreadEntry[]> {
  let query = db.select().from(threads).where(eq(threads.projectId, projectId));

  const rows = await query;

  return rows.map((r) => ({
    id: r.id,
    projectId: r.projectId,
    runnerId: r.runnerId,
    userId: r.userId,
    title: r.title,
    status: r.status,
    stage: r.stage,
    model: r.model,
    mode: r.mode,
    branch: r.branch,
    createdAt: r.createdAt,
    completedAt: r.completedAt,
  }));
}

/**
 * Remove a thread from the registry.
 */
export async function unregisterThread(threadId: string): Promise<void> {
  await db.delete(threads).where(eq(threads.id, threadId));
}
