/* eslint-disable max-lines, max-lines-per-function */
/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: infrastructure
 * @domain aggregate: Thread
 * @domain depends: Database, StageHistory, CommentRepository
 *
 * DB-agnostic thread repository. Accepts db + schema via dependency injection.
 */

import {
  eq,
  and,
  or,
  ne,
  like,
  desc,
  inArray,
  notExists,
  notInArray,
  count as drizzleCount,
  sql,
  isNotNull,
} from 'drizzle-orm';

import type { ThreadStage } from '../primitives.js';
import type { createCommentRepository } from './comment-repository.js';
import type { RepoDeps } from './deps.js';
import { createGrantRepository } from './grant-repository.js';
import type { createStageHistoryRepository } from './stage-history.js';
import { threadListColumns } from './thread-list-columns.js';

/** Max characters for the last-message snippet returned with thread lists */
const SNIPPET_MAX_LENGTH = 120;

/** Escape SQL LIKE wildcards so user input is treated as literal text */
function escapeLike(value: string): string {
  return value.replace(/%/g, '\\%').replace(/_/g, '\\_');
}

export type ThreadRepositoryDeps = RepoDeps & {
  /** Optional logger for info messages */
  log?: { info: (msg: string, meta?: any) => void };
  /** Comment repository instance (for getCommentCounts) */
  commentRepo: ReturnType<typeof createCommentRepository>;
  /** Stage history repository instance (for recordStageChange) */
  stageHistoryRepo: ReturnType<typeof createStageHistoryRepository>;
  /**
   * Told about every status write, with the status the row had just before.
   * Observation only: the write is not checked or blocked. When set, a status
   * write costs one extra read.
   */
  onStatusWrite?: (write: { threadId: string; from: string | null; to: string }) => void;
};

/** A finished run's timestamps: completion, and `updated_at` so a changed-threads read sees it. */
function finishedNow() {
  const now = new Date().toISOString();
  return { completedAt: now, updatedAt: now };
}

export function createThreadRepository(deps: ThreadRepositoryDeps) {
  const { db, schema, dbAll, dbGet, dbRun, log, commentRepo, stageHistoryRepo, onStatusWrite } =
    deps;
  const { getCommentCounts } = commentRepo;
  const { recordStageChange } = stageHistoryRepo;

  /**
   * Fetch the last non-empty assistant message snippet for a batch of thread IDs.
   *
   * One correlated subquery per thread walks `idx_messages_thread_timestamp`
   * backwards and stops at the first non-empty assistant row, usually after
   * one or two rows. The previous MAX(timestamp) GROUP BY read the full
   * `content` of every assistant message of every listed thread to evaluate
   * `content <> ''`. Works on both SQLite and PostgreSQL.
   */
  async function getLastAssistantSnippets(threadIds: string[]): Promise<Map<string, string>> {
    if (threadIds.length === 0) return new Map();

    // `"threads"."id"` is spelled out: inside a select Drizzle renders the
    // column unqualified, which the subquery would resolve to `m.id`.
    const snippet = sql<string | null>`(
      SELECT substr(m.content, 1, ${sql.raw(String(SNIPPET_MAX_LENGTH + 1))})
      FROM messages m
      WHERE m.thread_id = "threads"."id"
        AND m.role = 'assistant'
        AND m.content <> ''
      ORDER BY m.timestamp DESC
      LIMIT 1
    )`;
    const rows = await dbAll<{ threadId: string; content: string | null }>(
      db
        .select({ threadId: schema.threads.id, content: snippet.as('content') })
        .from(schema.threads)
        .where(inArray(schema.threads.id, threadIds)),
    );

    const map = new Map<string, string>();
    // One character more than the snippet is read, to know whether it was cut:
    // a cut snippet ends in an ellipsis, or it looks like the whole message.
    for (const row of rows) {
      if (!row.content) continue;
      const cut = row.content.length > SNIPPET_MAX_LENGTH;
      map.set(
        row.threadId,
        cut ? `${row.content.slice(0, SNIPPET_MAX_LENGTH).trimEnd()}…` : row.content,
      );
    }
    return map;
  }

  /**
   * Who-can-see filters for {@link listThreads}. Without an org: the caller's
   * own threads. In org mode: threads in the org's projects that the caller
   * owns OR that were explicitly shared with them — org membership grants
   * NOTHING on a thread (see auth/authorizer.ts), so other members' threads
   * are never listed by project scope alone. Returns `null` when the org has
   * no projects (nothing can match).
   */
  async function ownershipFilters(
    userId: string,
    organizationId?: string | null,
  ): Promise<ReturnType<typeof eq>[] | null> {
    const ownedByCaller = eq(schema.threads.userId, userId);
    if (!organizationId) return [ownedByCaller];

    const orgProjectIds = (
      await dbAll(
        db
          .select({ projectId: schema.teamProjects.projectId })
          .from(schema.teamProjects)
          .where(eq(schema.teamProjects.teamId, organizationId)),
      )
    ).map((r: any) => r.projectId);
    if (orgProjectIds.length === 0) return null;

    const sharedWithCaller = inArray(
      schema.threads.id,
      db
        .select({ threadId: schema.threadShares.threadId })
        .from(schema.threadShares)
        .where(eq(schema.threadShares.sharedWithUserId, userId)),
    );
    return [
      inArray(schema.threads.projectId, orgProjectIds),
      // SAFETY: or() returns undefined only when every operand is undefined; both
      // operands here are SQL conditions, so the result is an SQL condition.
      or(ownedByCaller, sharedWithCaller) as ReturnType<typeof eq>,
    ];
  }

  /** List threads, optionally filtered by projectId, userId, and archive status.
   *  Supports server-side pagination via limit/offset.
   *  `isScratch`:
   *    - `true`    → only scratch threads (`is_scratch = 1`)
   *    - `'exclude'` → only non-scratch (`is_scratch = 0`)
   *    - undefined → no filter
   */
  async function listThreads(opts: {
    projectId?: string;
    /** Threads of any of these projects. */
    projectIds?: string[];
    /** One kanban column; `archived` is the archived threads, whatever their stage. */
    stage?: ThreadStage;
    userId: string;
    includeArchived?: boolean;
    organizationId?: string | null;
    designId?: string;
    isScratch?: boolean | 'exclude';
    /** `updated`: last changed first, instead of pinned then by activity. */
    sort?: 'list' | 'updated';
    limit?: number;
    offset?: number;
  }): Promise<{ threads: any[]; total: number }> {
    const { projectId, userId, includeArchived, organizationId, designId, isScratch } = opts;
    const limit = opts.limit ?? 50;
    const offset = opts.offset ?? 0;
    const filters: ReturnType<typeof eq>[] = [];

    if (isScratch === true) {
      filters.push(eq(schema.threads.isScratch, 1));
    } else if (isScratch === 'exclude') {
      filters.push(eq(schema.threads.isScratch, 0));
    }

    const ownership = await ownershipFilters(userId, organizationId);
    if (!ownership) return { threads: [], total: 0 };
    filters.push(...ownership);
    if (projectId) {
      filters.push(eq(schema.threads.projectId, projectId));
    }
    if (designId) {
      filters.push(eq(schema.threads.designId, designId));
    }
    if (opts.projectIds) {
      filters.push(inArray(schema.threads.projectId, opts.projectIds));
    }
    if (opts.stage === 'archived') {
      filters.push(eq(schema.threads.archived, 1));
    } else if (opts.stage) {
      filters.push(eq(schema.threads.archived, 0), eq(schema.threads.stage, opts.stage));
    } else if (!includeArchived) {
      filters.push(eq(schema.threads.archived, 0));
    }

    const condition = filters.length > 0 ? and(...filters) : undefined;

    // Count total matching threads (cheap indexed query)
    const [{ total }] = await dbAll(
      db.select({ total: drizzleCount() }).from(schema.threads).where(condition),
    );

    const activityTime = sql`COALESCE(${schema.threads.completedAt}, ${schema.threads.createdAt})`;
    // The list's columns only: not the init info a thread's detail reads.
    const threads = await dbAll(
      db
        .select(threadListColumns(schema.threads))
        .from(schema.threads)
        .where(condition)
        .orderBy(
          ...(opts.sort === 'updated'
            ? [desc(schema.threads.updatedAt)]
            : [desc(schema.threads.pinned), desc(activityTime)]),
        )
        .limit(limit)
        .offset(offset),
    );

    if (threads.length > 0) {
      const ids = threads.map((t: any) => t.id);
      const counts = await getCommentCounts(ids);
      const snippets = await getLastAssistantSnippets(ids);
      return {
        threads: threads.map((t: any) => ({
          ...t,
          commentCount: counts.get(t.id) ?? 0,
          lastAssistantMessage: snippets.get(t.id),
        })),
        total: Number(total),
      };
    }
    return { threads, total: Number(total) };
  }

  /** List archived threads with pagination and search */
  async function listArchivedThreads(opts: {
    page: number;
    limit: number;
    search: string;
    userId: string;
    projectId?: string;
  }) {
    const { page, limit, search, userId, projectId } = opts;
    const offset = (page - 1) * limit;

    const safeSearch = search ? escapeLike(search) : '';
    const filters: ReturnType<typeof eq>[] = [eq(schema.threads.archived, 1)];

    filters.push(eq(schema.threads.userId, userId));

    // Archived threads are scoped per-project in the project settings view.
    if (projectId) {
      filters.push(eq(schema.threads.projectId, projectId));
    }

    if (search) {
      filters.push(
        // SAFETY: or() returns undefined only when every operand is undefined; the
        // three like() conditions are always defined, so this is an SQL condition.
        or(
          like(schema.threads.title, `%${safeSearch}%`),
          like(schema.threads.branch, `%${safeSearch}%`),
          like(schema.threads.status, `%${safeSearch}%`),
        ) as any,
      );
    }

    const conditions = and(...filters);

    const [{ total }] = await dbAll(
      db.select({ total: drizzleCount() }).from(schema.threads).where(conditions!),
    );

    const completionTime = sql`COALESCE(${schema.threads.completedAt}, ${schema.threads.createdAt})`;
    const threads = await dbAll(
      db
        .select()
        .from(schema.threads)
        .where(conditions!)
        .orderBy(desc(completionTime))
        .limit(limit)
        .offset(offset),
    );

    return { threads, total };
  }

  /** Get a single thread by ID */
  async function getThread(id: string) {
    return dbGet(db.select().from(schema.threads).where(eq(schema.threads.id, id)));
  }

  /** Get a thread by its external request ID (used by ingest mapper) */
  async function getThreadByExternalRequestId(requestId: string) {
    return dbGet(
      db.select().from(schema.threads).where(eq(schema.threads.externalRequestId, requestId)),
    );
  }

  /** Resolve active and historical sessions, preferring the original Funny thread. */
  async function getThreadBySessionId(sessionId: string) {
    return dbGet(
      db
        .select()
        .from(schema.threads)
        .where(
          or(
            eq(schema.threads.sessionId, sessionId),
            inArray(
              schema.threads.id,
              db
                .select({ threadId: schema.threadSessions.threadId })
                .from(schema.threadSessions)
                .where(eq(schema.threadSessions.sessionId, sessionId)),
            ),
          ),
        )
        .orderBy(
          sql`CASE WHEN ${schema.threads.createdBy} = 'external' THEN 1 ELSE 0 END`,
          schema.threads.createdAt,
          schema.threads.id,
        )
        .limit(1),
    );
  }

  /** Insert a new thread (atomic: thread insert + initial stage history) */
  async function createThread(data: typeof schema.threads.$inferInsert) {
    await db.transaction(async (tx) => {
      await dbRun(tx.insert(schema.threads).values(data));
      const initialStage = data.stage ?? 'backlog';
      await recordStageChange(data.id, null, initialStage, tx);
    });
  }

  /** Update thread fields by ID. Automatically bumps updatedAt.
   *  Wraps read-then-write + stage history in a transaction to prevent race conditions. */
  /** Tell `onStatusWrite` (if any) about a status write, before it is made. */
  async function reportStatusWrite(id: string, to: string): Promise<void> {
    if (!onStatusWrite) return;
    // An observer must never fail the write it observes: neither its read of
    // the current status nor the observer itself.
    try {
      const before = await dbGet<{ status: string }>(
        db
          .select({ status: schema.threads.status })
          .from(schema.threads)
          .where(eq(schema.threads.id, id)),
      );
      onStatusWrite({ threadId: id, from: before?.status ?? null, to });
    } catch {
      // Observation only.
    }
  }

  async function updateThread(
    id: string,
    updates: Partial<{
      status: string;
      sessionId: string | null;
      cost: number;
      completedAt: string | null;
      updatedAt: string;
      archived: number;
      pinned: number;
      stage: string;
      branch: string | null;
      baseBranch: string | null;
      worktreePath: string | null;
      mode: string;
      permissionMode: string;
      model: string;
      provider: string;
      initTools: string;
      initCwd: string;
      initSlashCommands: string;
      contextRecoveryReason: string | null;
    }>,
  ) {
    if (updates.status !== undefined) await reportStatusWrite(id, updates.status);

    if (updates.sessionId !== undefined) {
      // Persist ownership before replacing/clearing the active session. INSERT SELECT
      // avoids a read/write gap and also works for pre-migration threads.
      await dbRun(
        db
          .insert(schema.threadSessions)
          .select(
            db
              .select({ threadId: schema.threads.id, sessionId: schema.threads.sessionId })
              .from(schema.threads)
              .where(
                and(
                  eq(schema.threads.id, id),
                  isNotNull(schema.threads.sessionId),
                  ne(schema.threads.sessionId, ''),
                ),
              ),
          )
          .onConflictDoNothing(),
      );
      if (updates.sessionId) {
        // Claim the incoming ID too, so concurrent replacements cannot lose it.
        await dbRun(
          db
            .insert(schema.threadSessions)
            .select(
              db
                .select({
                  threadId: schema.threads.id,
                  sessionId: sql<string>`${updates.sessionId}`.as('session_id'),
                })
                .from(schema.threads)
                .where(eq(schema.threads.id, id)),
            )
            .onConflictDoNothing(),
        );
      }
    }

    const needsStageCheck = updates.stage !== undefined || updates.archived !== undefined;

    if (!needsStageCheck) {
      // Simple update — no stage history needed, skip transaction overhead
      const withTimestamp = { ...updates, updatedAt: new Date().toISOString() };
      await dbRun(db.update(schema.threads).set(withTimestamp).where(eq(schema.threads.id, id)));
      return;
    }

    // Wrap read + stage history + update in a transaction to prevent races
    await db.transaction(async (tx) => {
      if (updates.stage !== undefined) {
        const currentThread = await dbGet<{ stage: string }>(
          tx
            .select({ stage: schema.threads.stage })
            .from(schema.threads)
            .where(eq(schema.threads.id, id)),
        );

        if (currentThread && currentThread.stage !== updates.stage) {
          await recordStageChange(id, currentThread.stage, updates.stage, tx);
        }
      }

      if (updates.archived !== undefined) {
        const currentThread = await dbGet<{ stage: string; archived: number }>(
          tx
            .select({ stage: schema.threads.stage, archived: schema.threads.archived })
            .from(schema.threads)
            .where(eq(schema.threads.id, id)),
        );

        if (currentThread) {
          if (updates.archived === 1 && currentThread.archived === 0) {
            await recordStageChange(id, currentThread.stage, 'archived', tx);
          } else if (updates.archived === 0 && currentThread.archived === 1) {
            await recordStageChange(id, 'archived', updates.stage ?? currentThread.stage, tx);
          }
        }
      }

      // Always bump updatedAt on every thread update
      const withTimestamp = { ...updates, updatedAt: new Date().toISOString() };
      await dbRun(tx.update(schema.threads).set(withTimestamp).where(eq(schema.threads.id, id)));
    });
  }

  /** Delete a thread (cascade deletes messages + tool_calls) */
  async function deleteThread(id: string) {
    // Purge unified grants first — resource_grants is polymorphic and does NOT
    // cascade on thread delete (unified-rbac-grants).
    await createGrantRepository({ db, schema, dbAll, dbRun }).deleteGrantsForResource('thread', id);
    await dbRun(db.delete(schema.threads).where(eq(schema.threads.id, id)));
  }

  /** Mark stale (running/waiting) threads as interrupted. Called on server startup. */
  async function markStaleThreadsInterrupted(): Promise<void> {
    const staleCondition = and(
      or(eq(schema.threads.status, 'running'), eq(schema.threads.status, 'waiting')),
      ne(schema.threads.provider, 'external'),
    );

    const stale = await dbAll(
      db.select({ id: schema.threads.id }).from(schema.threads).where(staleCondition),
    );

    if (stale.length > 0) {
      await dbRun(
        db
          .update(schema.threads)
          .set({ status: 'interrupted', ...finishedNow() })
          .where(staleCondition),
      );
      log?.info(`Marked ${stale.length} stale thread(s) as interrupted`, {
        namespace: 'thread-manager',
        count: stale.length,
      });
    }
  }

  /** Mark stale external threads (running/pending) as stopped. Called on server startup. */
  async function markStaleExternalThreadsStopped(): Promise<void> {
    const staleCondition = and(
      or(
        eq(schema.threads.status, 'running'),
        eq(schema.threads.status, 'pending'),
        eq(schema.threads.status, 'waiting'),
      ),
      eq(schema.threads.provider, 'external'),
    );

    const stale = await dbAll(
      db.select({ id: schema.threads.id }).from(schema.threads).where(staleCondition),
    );

    if (stale.length > 0) {
      await dbRun(
        db
          .update(schema.threads)
          .set({ status: 'stopped', ...finishedNow() })
          .where(staleCondition),
      );
      log?.info(`Marked ${stale.length} stale external thread(s) as stopped`, {
        namespace: 'thread-manager',
        count: stale.length,
      });
    }
  }

  /**
   * Mark stale running threads for a specific runner as interrupted and return them.
   * Called by the runner on startup so it can auto-resume interrupted work.
   * Only targets threads that were actively `running` (not `waiting` — those need user input).
   *
   * A thread one of its commands holds (a running `funny_run_command` job that
   * is not a service) is not stale: its command survives the runner, and the
   * job scanner wakes its agent when the command ends or turns out to be gone
   * (openspec `thread-running-while-command-holds`).
   *
   * `listOnly` marks nothing, so a runner that lost the answer can ask again;
   * it then marks the ones it will resume by naming them in `threadIds`.
   */
  async function markAndListStaleThreads(
    runnerId: string,
    options: { listOnly?: boolean; threadIds?: string[] } = {},
  ): Promise<any[]> {
    const heldByCommand = db
      .select({ id: schema.jobs.id })
      .from(schema.jobs)
      .where(
        and(
          eq(schema.jobs.threadId, schema.threads.id),
          eq(schema.jobs.status, 'running'),
          // Only a command holds (`jobHoldsThread`): not a service, nor an
          // agent task, which ended with the agent's process.
          notInArray(schema.jobs.kind, ['service', 'agent_task']),
        ),
      );
    const staleCondition = and(
      eq(schema.threads.status, 'running'),
      eq(schema.threads.runnerId, runnerId),
      ne(schema.threads.provider, 'external'),
      notExists(heldByCommand),
      options.threadIds?.length ? inArray(schema.threads.id, options.threadIds) : undefined,
    );

    const stale = await dbAll(db.select().from(schema.threads).where(staleCondition));

    if (stale.length > 0 && !options.listOnly) {
      await dbRun(
        db
          .update(schema.threads)
          .set({ status: 'interrupted', ...finishedNow() })
          .where(staleCondition),
      );
      log?.info(`Marked ${stale.length} stale thread(s) as interrupted for runner auto-resume`, {
        namespace: 'thread-manager',
        runnerId,
        count: stale.length,
        threadIds: stale.map((t) => t.id),
      });
    }

    return stale;
  }

  /**
   * Replace a thread's title only while it is still `expected` (compare and
   * set): false when it was renamed, or the thread is gone.
   */
  async function replaceTitle(id: string, expected: string, title: string): Promise<boolean> {
    const rows = await dbAll<{ id: string }>(
      db
        .update(schema.threads)
        .set({ title, updatedAt: new Date().toISOString() })
        .where(and(eq(schema.threads.id, id), eq(schema.threads.title, expected)))
        .returning({ id: schema.threads.id }),
    );
    return rows.length > 0;
  }

  return {
    listThreads,
    listArchivedThreads,
    getThread,
    getThreadByExternalRequestId,
    getThreadBySessionId,
    createThread,
    updateThread,
    replaceTitle,
    deleteThread,
    markStaleThreadsInterrupted,
    markStaleExternalThreadsStopped,
    markAndListStaleThreads,
  };
}
