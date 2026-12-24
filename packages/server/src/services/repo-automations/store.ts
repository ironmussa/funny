/**
 * The rows of the repository's automations and of their reading (openspec
 * repo-automations, D8 and D9), and the automations that follow them.
 *
 * @domain subdomain: Automation
 * @domain type: repository
 * @domain layer: infrastructure
 */

import { createHash } from 'node:crypto';

import { and, eq, gte, inArray, isNotNull, isNull, lte, or } from 'drizzle-orm';

import { db, dbAll, dbGet, dbRun } from '../../db/index.js';
import * as schema from '../../db/schema.js';
import type { DefinitionsPlan, DefinitionWrite } from './plan.js';

const { automations, projects, repoAutomations, repoAutomationSyncs, threads } = schema;

export type RepoAutomationRow = typeof repoAutomations.$inferSelect;
export type RepoSync = typeof repoAutomationSyncs.$inferSelect;
export type AutomationRow = typeof automations.$inferSelect;

// ── Reading the repository ───────────────────────────────────────

export const getSync = (projectId: string) =>
  dbGet<RepoSync>(
    db.select().from(repoAutomationSyncs).where(eq(repoAutomationSyncs.projectId, projectId)),
  );

/**
 * Take the reading of a project until `leaseUntil`: one process reads it at a
 * time. `due` also asks that its next check has come. Undefined: not taken.
 */
export async function takeSync(
  projectId: string,
  at: { now: string; leaseUntil: string; nextCheckAt: string },
  due: boolean,
): Promise<RepoSync | undefined> {
  await dbRun(
    db.insert(repoAutomationSyncs).values({ projectId, nextCheckAt: at.now }).onConflictDoNothing(),
  );
  const rows = await dbAll<RepoSync>(
    db
      .update(repoAutomationSyncs)
      .set({ leaseUntil: at.leaseUntil, nextCheckAt: at.nextCheckAt })
      .where(
        and(
          eq(repoAutomationSyncs.projectId, projectId),
          or(isNull(repoAutomationSyncs.leaseUntil), lte(repoAutomationSyncs.leaseUntil, at.now)),
          due ? lte(repoAutomationSyncs.nextCheckAt, at.now) : undefined,
        ),
      )
      .returning(),
  );
  return rows[0];
}

/** Write to the reading while this process still holds it. False: another one took it. */
export async function updateSync(
  { projectId, leaseUntil }: Pick<RepoSync, 'projectId' | 'leaseUntil'>,
  updates: Partial<typeof repoAutomationSyncs.$inferInsert>,
): Promise<boolean> {
  if (leaseUntil === null) return false;
  const rows = await dbAll<{ projectId: string }>(
    db
      .update(repoAutomationSyncs)
      .set(updates)
      .where(
        and(
          eq(repoAutomationSyncs.projectId, projectId),
          eq(repoAutomationSyncs.leaseUntil, leaseUntil),
        ),
      )
      .returning({ projectId: repoAutomationSyncs.projectId }),
  );
  return rows.length > 0;
}

/** The projects to read now: in use lately, or with automations of their repository. */
export async function dueProjects(now: string, activeSince: string): Promise<string[]> {
  const [active, defining, syncs] = await Promise.all([
    dbAll<{ id: string | null }>(
      db
        .selectDistinct({ id: threads.projectId })
        .from(threads)
        .where(and(isNotNull(threads.projectId), gte(threads.updatedAt, activeSince))),
    ),
    dbAll<{ id: string }>(
      db
        .selectDistinct({ id: repoAutomations.projectId })
        .from(repoAutomations)
        .where(isNull(repoAutomations.removedAt)),
    ),
    dbAll<{ id: string; next: string }>(
      db
        .select({ id: repoAutomationSyncs.projectId, next: repoAutomationSyncs.nextCheckAt })
        .from(repoAutomationSyncs),
    ),
  ]);
  const next = new Map(syncs.map((sync) => [sync.id, sync.next]));
  const ids = new Set([...active, ...defining].flatMap(({ id }) => id ?? []));
  return [...ids]
    .filter((id) => (next.get(id) ?? '') <= now)
    .sort((a, b) => (next.get(a) ?? '').localeCompare(next.get(b) ?? ''));
}

export async function projectOwner(projectId: string): Promise<string | undefined> {
  const row = await dbGet<{ userId: string }>(
    db.select({ userId: projects.userId }).from(projects).where(eq(projects.id, projectId)),
  );
  return row?.userId;
}

// ── Definitions ──────────────────────────────────────────────────

export const listDefinitions = (projectId: string) =>
  dbAll<RepoAutomationRow>(
    db
      .select()
      .from(repoAutomations)
      .where(eq(repoAutomations.projectId, projectId))
      .orderBy(repoAutomations.path),
  );

export const getDefinition = (id: string) =>
  dbGet<RepoAutomationRow>(db.select().from(repoAutomations).where(eq(repoAutomations.id, id)));

/** The same row whichever process writes it: named by what it stands for. */
const rowId = (projectId: string, { definitionId, path }: DefinitionWrite) =>
  createHash('sha256')
    .update(JSON.stringify([projectId, definitionId ? 'id' : 'path', definitionId ?? path]))
    .digest('hex')
    .slice(0, 24);

/** Store what the files are now. A removed one keeps its row: its automation points at it. */
export async function writeDefinitions(
  projectId: string,
  plan: DefinitionsPlan,
  { commit, now }: { commit: string; now: string },
): Promise<void> {
  for (const write of plan.writes) {
    const { definitionId, path, error, valid } = write;
    const values = {
      path,
      error,
      removedAt: null,
      updatedAt: now,
      ...(valid && {
        definition: JSON.stringify(valid.definition),
        sources: valid.sources,
        definitionVersion: valid.version,
        commitSha: commit,
      }),
    };
    await dbRun(
      db
        .insert(repoAutomations)
        .values({
          id: rowId(projectId, write),
          projectId,
          definitionId,
          createdAt: now,
          ...values,
        })
        .onConflictDoUpdate({ target: repoAutomations.id, set: values }),
    );
  }
  if (plan.removed.length > 0) {
    await dbRun(
      db
        .update(repoAutomations)
        .set({ removedAt: now, error: null, updatedAt: now })
        .where(inArray(repoAutomations.id, plan.removed)),
    );
  }
  if (plan.dropped.length > 0) {
    await dbRun(db.delete(repoAutomations).where(inArray(repoAutomations.id, plan.dropped)));
  }
}

// ── The automations that follow them ─────────────────────────────

/** The automations of a project that follow a definition, or wait for one. */
export const followers = (projectId: string) =>
  dbAll<AutomationRow>(
    db
      .select()
      .from(automations)
      .where(
        and(
          eq(automations.projectId, projectId),
          or(isNotNull(automations.repoAutomationId), isNotNull(automations.pendingDefinitionId)),
        ),
      ),
  );

export const automationOf = (repoAutomationId: string) =>
  dbGet<AutomationRow>(
    db.select().from(automations).where(eq(automations.repoAutomationId, repoAutomationId)),
  );

/** What an automation has to be still for a change to be written. */
interface Held {
  userId?: string;
  enabled?: number;
  repoAutomationId?: string;
  pendingDefinitionId?: string;
}

/** Update an automation while `held` is still so. False: it changed meanwhile. */
export async function updateWhile(
  id: string,
  held: Held,
  updates: Partial<typeof automations.$inferInsert>,
): Promise<boolean> {
  const { userId, enabled, repoAutomationId, pendingDefinitionId } = held;
  const conditions = [
    userId === undefined ? undefined : eq(automations.userId, userId),
    enabled === undefined ? undefined : eq(automations.enabled, enabled),
    repoAutomationId === undefined ? undefined : eq(automations.repoAutomationId, repoAutomationId),
    pendingDefinitionId === undefined
      ? undefined
      : eq(automations.pendingDefinitionId, pendingDefinitionId),
  ];
  const rows = await dbAll<{ id: string }>(
    db
      .update(automations)
      .set({ ...updates, updatedAt: new Date().toISOString() })
      .where(and(eq(automations.id, id), ...conditions))
      .returning({ id: automations.id }),
  );
  return rows.length > 0;
}

/** Add the automation of a definition. False: the definition has one already. */
export async function insertFollower(values: typeof automations.$inferInsert): Promise<boolean> {
  const rows = await dbAll<{ id: string }>(
    db.insert(automations).values(values).onConflictDoNothing().returning({ id: automations.id }),
  );
  return rows.length > 0;
}
