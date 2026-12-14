/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * Storage cleanup rows (openspec `storage-cleanup`): a user's policy, the next
 * hourly run (claimed with a compare-and-set, so one server process runs it),
 * the last run's report, a project's override, and the thread rows the planner
 * reads.
 */
import { parseStoredJson } from '@funny/shared/json-validation';
import {
  CleanupReport,
  type CleanupThreadRow,
  DEFAULT_WORKTREE_CLEANUP_POLICY,
  parseStoredPolicy,
  ProjectWorktreeCleanup,
  type WorktreeCleanupPolicy,
} from '@funny/shared/worktree-cleanup';
import { and, eq, inArray, isNotNull, isNull, like, or } from 'drizzle-orm';
import { z } from 'zod';

import { db, dbAll, dbGet, dbRun } from '../../db/index.js';
import * as schema from '../../db/schema.js';
import { log } from '../../lib/logger.js';

const settings = schema.worktreeCleanupSettings;

/** The user's policy; the default (cleanup off) when they never saved one. */
export async function getPolicy(userId: string): Promise<WorktreeCleanupPolicy> {
  const row = await dbGet<{ policy: string }>(
    db.select({ policy: settings.policy }).from(settings).where(eq(settings.userId, userId)),
  );
  if (!row) return DEFAULT_WORKTREE_CLEANUP_POLICY;
  // A field added after the row was saved takes its default.
  const parsed = parseStoredPolicy(row.policy);
  if (!parsed.ok) {
    log.warn('Unreadable worktree cleanup policy; using the default', {
      namespace: 'storage-cleanup',
      userId,
      error: parsed.error,
    });
    return DEFAULT_WORKTREE_CLEANUP_POLICY;
  }
  return parsed.value;
}

/** Saves the policy; the next hourly run is due now (the change runs at once). */
export async function savePolicy(userId: string, policy: WorktreeCleanupPolicy): Promise<void> {
  const now = new Date().toISOString();
  await dbRun(
    db
      .insert(settings)
      .values({ userId, policy: JSON.stringify(policy), nextRunAt: null, updatedAt: now })
      .onConflictDoUpdate({
        target: settings.userId,
        set: { policy: JSON.stringify(policy), nextRunAt: null, updatedAt: now },
      }),
  );
}

export async function getLastReport(userId: string): Promise<CleanupReport | null> {
  const row = await dbGet<{ lastReport: string | null }>(
    db
      .select({ lastReport: settings.lastReport })
      .from(settings)
      .where(eq(settings.userId, userId)),
  );
  if (!row?.lastReport) return null;
  const parsed = parseStoredJson(CleanupReport, row.lastReport, 'cleanup report');
  return parsed.ok ? parsed.value : null;
}

/** Stores a run's report, creating the user's row with the default policy if needed. */
export async function saveReport(userId: string, report: CleanupReport): Promise<void> {
  const now = new Date().toISOString();
  await dbRun(
    db
      .insert(settings)
      .values({
        userId,
        policy: JSON.stringify(DEFAULT_WORKTREE_CLEANUP_POLICY),
        lastReport: JSON.stringify(report),
        updatedAt: now,
      })
      .onConflictDoUpdate({ target: settings.userId, set: { lastReport: JSON.stringify(report) } }),
  );
}

/** The users whose cleanup may run on its own: their policy is on, or one of their projects is custom. */
export async function listScheduledUsers(): Promise<
  Array<{ userId: string; nextRunAt: string | null }>
> {
  const rows = await dbAll<{ userId: string; policy: string; nextRunAt: string | null }>(
    db
      .select({ userId: settings.userId, policy: settings.policy, nextRunAt: settings.nextRunAt })
      .from(settings),
  );
  const known = new Map(rows.map((r) => [r.userId, r]));
  const users = new Map<string, string | null>();
  for (const row of rows) {
    if (parseStoredJson(z.object({ enabled: z.literal(true) }), row.policy).ok) {
      users.set(row.userId, row.nextRunAt);
    }
  }

  // A project's custom rules run even while its members' own cleanup is off.
  const custom = await dbAll<{ id: string }>(
    db
      .select({ id: schema.projects.id })
      .from(schema.projects)
      .where(like(schema.projects.worktreeCleanup, '%"custom"%')),
  );
  if (custom.length > 0) {
    const owners = await dbAll<{ userId: string }>(
      db
        .selectDistinct({ userId: schema.threads.userId })
        .from(schema.threads)
        .where(
          and(
            inArray(
              schema.threads.projectId,
              custom.map((p) => p.id),
            ),
            isNotNull(schema.threads.worktreePath),
          ),
        ),
    );
    for (const { userId } of owners) {
      if (!users.has(userId)) users.set(userId, known.get(userId)?.nextRunAt ?? null);
    }
  }
  return [...users].map(([userId, nextRunAt]) => ({ userId, nextRunAt }));
}

/**
 * Takes the user's due run: moves `next_run_at` from what was read to `next`.
 * Only the process whose update matched runs it. A user without a row gets one.
 */
export async function claimRun(
  userId: string,
  stored: string | null,
  next: string,
): Promise<boolean> {
  const now = new Date().toISOString();
  const existing = await dbGet<{ userId: string }>(
    db.select({ userId: settings.userId }).from(settings).where(eq(settings.userId, userId)),
  );
  if (!existing) {
    const inserted = await dbAll<{ userId: string }>(
      db
        .insert(settings)
        .values({
          userId,
          policy: JSON.stringify(DEFAULT_WORKTREE_CLEANUP_POLICY),
          nextRunAt: next,
          updatedAt: now,
        })
        .onConflictDoNothing()
        .returning({ userId: settings.userId }),
    );
    return inserted.length > 0;
  }
  const held = stored === null ? isNull(settings.nextRunAt) : eq(settings.nextRunAt, stored);
  const rows = await dbAll<{ userId: string }>(
    db
      .update(settings)
      .set({ nextRunAt: next })
      .where(and(eq(settings.userId, userId), held))
      .returning({ userId: settings.userId }),
  );
  return rows.length > 0;
}

// ── Project override ─────────────────────────────────────────────

export async function getProjectOverride(projectId: string): Promise<ProjectWorktreeCleanup> {
  const row = await dbGet<{ worktreeCleanup: string | null }>(
    db
      .select({ worktreeCleanup: schema.projects.worktreeCleanup })
      .from(schema.projects)
      .where(eq(schema.projects.id, projectId)),
  );
  return decodeOverride(row?.worktreeCleanup ?? null);
}

export async function saveProjectOverride(
  projectId: string,
  override: ProjectWorktreeCleanup,
): Promise<void> {
  await dbRun(
    db
      .update(schema.projects)
      .set({ worktreeCleanup: override.mode === 'inherit' ? null : JSON.stringify(override) })
      .where(eq(schema.projects.id, projectId)),
  );
}

function decodeOverride(raw: string | null): ProjectWorktreeCleanup {
  if (!raw) return { mode: 'inherit' };
  const parsed = parseStoredJson(ProjectWorktreeCleanup, raw, 'project worktree cleanup');
  return parsed.ok ? parsed.value : { mode: 'inherit' };
}

/** The overrides of the given projects (absent = inherit). */
export async function getProjectOverrides(
  projectIds: string[],
): Promise<Map<string, ProjectWorktreeCleanup>> {
  const result = new Map<string, ProjectWorktreeCleanup>();
  if (projectIds.length === 0) return result;
  const rows = await dbAll<{ id: string; worktreeCleanup: string | null }>(
    db
      .select({ id: schema.projects.id, worktreeCleanup: schema.projects.worktreeCleanup })
      .from(schema.projects)
      .where(inArray(schema.projects.id, projectIds)),
  );
  for (const row of rows) result.set(row.id, decodeOverride(row.worktreeCleanup));
  return result;
}

// ── Thread rows ──────────────────────────────────────────────────

/** Whether a thread id appears in a factory run (the factory removes its own worktrees). */
async function factoryThreadIds(): Promise<Set<string>> {
  const rows = await dbAll<{ threadIds: string | null }>(
    db
      .select({ threadIds: schema.factoryRuns.threadIds })
      .from(schema.factoryRuns)
      .where(isNotNull(schema.factoryRuns.threadIds)),
  );
  const ids = new Set<string>();
  for (const row of rows) {
    const parsed = parseStoredJson(z.array(z.string()), row.threadIds ?? '[]');
    if (parsed.ok) for (const id of parsed.value) ids.add(id);
  }
  return ids;
}

/**
 * The threads among `ids` with a pending watcher (a scheduled wake) or a
 * running background job: their worktree is in use whatever their status.
 */
async function busyThreadIds(ids: string[]): Promise<Set<string>> {
  const busy = new Set<string>();
  for (const chunk of chunks(ids, 500)) {
    const watching = await dbAll<{ threadId: string }>(
      db
        .select({ threadId: schema.watchers.threadId })
        .from(schema.watchers)
        .where(
          and(inArray(schema.watchers.threadId, chunk), eq(schema.watchers.status, 'pending')),
        ),
    );
    const running = await dbAll<{ threadId: string }>(
      db
        .select({ threadId: schema.jobs.threadId })
        .from(schema.jobs)
        .where(and(inArray(schema.jobs.threadId, chunk), eq(schema.jobs.status, 'running'))),
    );
    for (const r of [...watching, ...running]) busy.add(r.threadId);
  }
  return busy;
}

/**
 * The rows the planner reads: the user's worktree and scratch threads, and
 * every thread (anyone's) naming one of the same worktree paths, so a shared
 * worktree is never taken for a single thread's.
 */
export async function loadCleanupThreads(userId: string): Promise<CleanupThreadRow[]> {
  const t = schema.threads;
  const columns = {
    id: t.id,
    userId: t.userId,
    projectId: t.projectId,
    isScratch: t.isScratch,
    mode: t.mode,
    runtime: t.runtime,
    provider: t.provider,
    status: t.status,
    archived: t.archived,
    worktreePath: t.worktreePath,
    branch: t.branch,
    updatedAt: t.updatedAt,
    completedAt: t.completedAt,
  };
  type Row = {
    id: string;
    userId: string;
    projectId: string | null;
    isScratch: number;
    mode: string;
    runtime: string;
    provider: string;
    status: string;
    archived: number;
    worktreePath: string | null;
    branch: string | null;
    updatedAt: string;
    completedAt: string | null;
  };
  const own = await dbAll<Row>(
    db
      .select(columns)
      .from(t)
      .where(and(eq(t.userId, userId), or(isNotNull(t.worktreePath), eq(t.isScratch, 1)))),
  );
  const paths = [...new Set(own.map((r) => r.worktreePath).filter((p): p is string => !!p))];
  const others =
    paths.length === 0
      ? []
      : await dbAll<Row>(db.select(columns).from(t).where(inArray(t.worktreePath, paths)));
  const rows = new Map<string, Row>();
  for (const row of [...own, ...others]) rows.set(row.id, row);
  const ids = [...rows.keys()];

  const busy = await busyThreadIds(ids);
  const managed = await factoryThreadIds();

  return [...rows.values()].map((row) => ({
    id: row.id,
    projectId: row.projectId,
    isScratch: row.isScratch === 1,
    mode: row.mode,
    runtime: row.runtime,
    provider: row.provider,
    status: row.status,
    archived: row.archived === 1,
    worktreePath: row.worktreePath,
    branch: row.branch,
    updatedAt: row.updatedAt,
    completedAt: row.completedAt,
    managed: managed.has(row.id),
    hasEnabledSchedule: busy.has(row.id),
    // Another user's thread on the same path counts for sharing, never as a candidate.
    foreign: row.userId !== userId,
  }));
}

/** Whether a factory run names the thread (the factory removes its own worktrees). */
export async function isFactoryThread(threadId: string): Promise<boolean> {
  return (await factoryThreadIds()).has(threadId);
}

/** The fields the archive / Done cleanup re-reads before it asks the runner. */
export async function readPutAwayThread(threadId: string): Promise<{
  archived: boolean;
  stage: string | null;
  status: string;
  worktreePath: string | null;
  busy: boolean;
} | null> {
  const t = schema.threads;
  const row = await dbGet<{
    archived: number;
    stage: string | null;
    status: string;
    worktreePath: string | null;
  }>(
    db
      .select({
        archived: t.archived,
        stage: t.stage,
        status: t.status,
        worktreePath: t.worktreePath,
      })
      .from(t)
      .where(eq(t.id, threadId)),
  );
  if (!row) return null;
  const busy = (await busyThreadIds([threadId])).has(threadId);
  return { ...row, archived: !!row.archived, busy };
}

/** A removed worktree whose branch stays: the row keeps the branch name. */
export async function forgetWorktreePath(threadId: string): Promise<void> {
  await dbRun(
    db
      .update(schema.threads)
      .set({ worktreePath: null, updatedAt: new Date().toISOString() })
      .where(eq(schema.threads.id, threadId)),
  );
}

/** The other threads naming a worktree path (a deleted thread's worktree is shared while one remains). */
export async function threadsUsingWorktree(path: string): Promise<string[]> {
  const rows = await dbAll<{ id: string }>(
    db
      .select({ id: schema.threads.id })
      .from(schema.threads)
      .where(eq(schema.threads.worktreePath, path)),
  );
  return rows.map((r) => r.id);
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
