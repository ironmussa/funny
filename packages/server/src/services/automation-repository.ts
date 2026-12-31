/**
 * Automation CRUD + run tracking backed by the server's database.
 * Pure data operations only — scheduler hooks live in the runtime.
 */

import {
  AUTOMATION_RUN_WRITTEN_FROM,
  type AutomationRunState,
  OPEN_AUTOMATION_RUN_STATES,
} from '@funny/shared/automation-run-machine';
import type { AutomationRunFailure } from '@funny/shared/contracts/automations';
import {
  eq,
  and,
  asc,
  desc,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  max,
  ne,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';

import { db, dbAll, dbGet, dbRun } from '../db/index.js';
import * as schema from '../db/schema.js';

/** Columns an automation update may set. */
export type AutomationRowUpdate = Partial<typeof schema.automations.$inferInsert>;

/** Columns a run update may set. */
type AutomationRunUpdate = Partial<typeof schema.automationRuns.$inferInsert>;

// ── Automation CRUD ──────────────────────────────────────────────

export async function listAutomations(projectId?: string, userId?: string) {
  const filters: ReturnType<typeof eq>[] = [];

  if (projectId) {
    filters.push(eq(schema.automations.projectId, projectId));
  }

  if (userId) {
    filters.push(eq(schema.automations.userId, userId));
  }

  const condition = filters.length > 0 ? and(...filters) : undefined;
  return dbAll(
    db
      .select()
      .from(schema.automations)
      .where(condition)
      .orderBy(desc(schema.automations.createdAt)),
  );
}

export async function getAutomation(id: string) {
  return dbGet(db.select().from(schema.automations).where(eq(schema.automations.id, id)));
}

/** Raw DB update — no scheduler hooks. */
export async function updateAutomationRow(id: string, updates: AutomationRowUpdate) {
  updates.updatedAt = new Date().toISOString();
  await dbRun(db.update(schema.automations).set(updates).where(eq(schema.automations.id, id)));
}

/**
 * Take a scheduled occurrence: move `next_run_at` from `stored` to `next`, as a
 * compare-and-set. False when the row no longer holds `stored`: another server
 * process took the occurrence, or the automation was rescheduled meanwhile.
 */
export async function claimOccurrence(
  id: string,
  stored: string | null,
  next: string | null,
): Promise<boolean> {
  const held =
    stored === null
      ? isNull(schema.automations.nextRunAt)
      : eq(schema.automations.nextRunAt, stored);
  const rows = await dbAll<{ id: string }>(
    db
      .update(schema.automations)
      .set({ nextRunAt: next, updatedAt: new Date().toISOString() })
      .where(and(eq(schema.automations.id, id), held))
      .returning({ id: schema.automations.id }),
  );
  return rows.length > 0;
}

/**
 * Record that this process takes the occurrence `occurrence` names (the
 * scheduler's key: the next run time it was taken from and the one it moves
 * the automation to). False when a process already recorded it: that
 * one runs the occurrence. Unlike `claimOccurrence`, it does not depend on what
 * `next_run_at` holds, which scheduling rewrites without a condition.
 */
export async function recordOccurrenceClaim(
  automationId: string,
  occurrence: string,
  claimedAt: string,
): Promise<boolean> {
  const rows = await dbAll<{ automationId: string }>(
    db
      .insert(schema.automationOccurrenceClaims)
      .values({ automationId, nextRunAt: occurrence, claimedAt })
      .onConflictDoNothing()
      .returning({ automationId: schema.automationOccurrenceClaims.automationId }),
  );
  return rows.length > 0;
}

/**
 * Take the closing of the automation's permanent issue for the sweep that
 * started at `sweptAt` (ISO). False when another server process took it in the
 * same hour, the sweep's period: that one closes the issue and records it. A
 * claim of the same table, whose key no occurrence has.
 */
export function claimPermanentClose(
  automationId: string,
  issueNumber: number,
  sweptAt: string,
): Promise<boolean> {
  const hour = sweptAt.slice(0, 'YYYY-MM-DDTHH'.length);
  return recordOccurrenceClaim(automationId, `close-issue:${issueNumber}@${hour}`, sweptAt);
}

/** Delete occurrence claims taken before `cutoffIso`. */
export async function pruneOccurrenceClaims(cutoffIso: string): Promise<void> {
  await dbRun(
    db
      .delete(schema.automationOccurrenceClaims)
      .where(lt(schema.automationOccurrenceClaims.claimedAt, cutoffIso)),
  );
}

// ── Run CRUD ─────────────────────────────────────────────────────

/** The version of its definition that a run of an automation of the repository follows. */
export const versionOfRun = ({
  definitionVersion,
  definitionCommit,
}: Pick<typeof schema.automations.$inferSelect, 'definitionVersion' | 'definitionCommit'>) => ({
  definitionVersion,
  definitionCommit,
});

/** Insert a run in the state it starts in. */
export async function createRun(data: {
  id: string;
  automationId: string;
  threadId: string | null;
  status: AutomationRunState;
  triageStatus: string;
  startedAt: string;
  checkDeadlineAt?: string;
  definitionVersion?: string | null;
  definitionCommit?: string | null;
  hasFindings?: number;
  summary?: string;
  failureCause?: AutomationRunFailure;
  completedAt?: string;
}) {
  await dbRun(db.insert(schema.automationRuns).values(data));
}

/**
 * Move a run to `to`, as a compare-and-set from the states the machine allows
 * (`automation-run-machine`). False when the run is in none of them (another
 * completion or the stale sweep got there first): nothing is written. With
 * `refusedReplyId`, also false when the run refused another reply meanwhile:
 * it is then `running` again, for a new answer. A failed run only goes back to
 * `running`, when its agent was interrupted (`retryOpening` is its other way out).
 */
export async function transitionRun(
  id: string,
  to: AutomationRunState,
  updates: Omit<AutomationRunUpdate, 'status'>,
  read?: { refusedReplyId: string | null },
): Promise<boolean> {
  const { automationRuns: runs } = schema;
  const from = [...AUTOMATION_RUN_WRITTEN_FROM[to]];
  const sameReply =
    read &&
    (read.refusedReplyId === null
      ? isNull(runs.refusedReplyId)
      : eq(runs.refusedReplyId, read.refusedReplyId));
  const rows = await dbAll<{ id: string }>(
    db
      .update(runs)
      .set({ ...updates, status: to })
      .where(
        and(
          eq(runs.id, id),
          inArray(runs.status, from),
          or(
            ne(runs.status, 'failed'),
            to === 'running' ? isNotNull(runs.interruptedAt) : undefined,
          ),
          sameReply,
        ),
      )
      .returning({ id: runs.id }),
  );
  return rows.length > 0;
}

/**
 * Take a run whose issues could not be opened back to `opening`, until
 * `deadline`. False when it is not one, or another process took it. Its agent
 * is not asked for another answer: its workspace is gone.
 */
export async function retryOpening(id: string, deadline: string): Promise<boolean> {
  const { automationRuns: runs } = schema;
  const rows = await dbAll<{ id: string }>(
    db
      .update(runs)
      .set({
        status: 'opening',
        checkDeadlineAt: deadline,
        failureCause: null,
        completedAt: null,
        refusedReplyId: sql`coalesce(${runs.refusedReplyId}, '')`,
      })
      .where(and(eq(runs.id, id), eq(runs.status, 'failed'), eq(runs.failureCause, 'issues')))
      .returning({ id: runs.id }),
  );
  return rows.length > 0;
}

/** Its owner acted on a run that waited for review. */
export async function markRunReviewed(id: string): Promise<void> {
  const { automationRuns: runs } = schema;
  await dbRun(
    db
      .update(runs)
      .set({ triageStatus: 'reviewed' })
      .where(and(eq(runs.id, id), eq(runs.triageStatus, 'pending'))),
  );
}

/** The newest completed run of each of these automations. */
export async function latestCompletedRuns(
  automationIds: readonly string[],
): Promise<{ id: string; automationId: string; startedAt: string; completedAt: string | null }[]> {
  if (automationIds.length === 0) return [];
  const { automationRuns: runs } = schema;
  const completed = and(
    inArray(runs.automationId, [...automationIds]),
    eq(runs.status, 'completed'),
  );
  const latest = db
    .select({ automationId: runs.automationId, at: max(runs.startedAt).as('latest_at') })
    .from(runs)
    .where(completed)
    .groupBy(runs.automationId)
    .as('latest');
  return dbAll(
    db
      .select({
        id: runs.id,
        automationId: runs.automationId,
        startedAt: runs.startedAt,
        completedAt: runs.completedAt,
      })
      .from(runs)
      .innerJoin(
        latest,
        and(eq(latest.automationId, runs.automationId), eq(latest.at, runs.startedAt)),
      )
      .where(completed),
  );
}

/** Give a run that is still checking the thread it works in. False when it ended meanwhile. */
export async function attachThread(id: string, threadId: string): Promise<boolean> {
  const { automationRuns: runs } = schema;
  const rows = await dbAll<{ id: string }>(
    db
      .update(runs)
      .set({ threadId })
      .where(and(eq(runs.id, id), eq(runs.status, 'checking')))
      .returning({ id: runs.id }),
  );
  return rows.length > 0;
}

/** Ended runs whose workspace is not known to be gone. */
const uncleaned = () =>
  and(
    isNull(schema.automationRuns.workspaceClearedAt),
    notInArray(schema.automationRuns.status, [...OPEN_AUTOMATION_RUN_STATES]),
  );

export async function uncleanedRun(id: string) {
  const { automationRuns: runs } = schema;
  return dbGet<{ threadId: string | null; interruptedAt: string | null }>(
    db
      .select({ threadId: runs.threadId, interruptedAt: runs.interruptedAt })
      .from(runs)
      .where(and(eq(runs.id, id), uncleaned())),
  );
}

/** Those that started after `since` (ISO), oldest first. */
export async function uncleanedRuns(since: string): Promise<string[]> {
  const { automationRuns: runs } = schema;
  const rows = await dbAll<{ id: string }>(
    db
      .select({ id: runs.id })
      .from(runs)
      .where(and(uncleaned(), gt(runs.startedAt, since)))
      .orderBy(asc(runs.startedAt)),
  );
  return rows.map(({ id }) => id);
}

export async function markWorkspaceCleared(
  id: string,
  change: { threadId?: null } = {},
): Promise<void> {
  const workspaceClearedAt = new Date().toISOString();
  await dbRun(
    db
      .update(schema.automationRuns)
      .set({ ...change, workspaceClearedAt })
      .where(eq(schema.automationRuns.id, id)),
  );
}

export async function getRunByThreadId(threadId: string) {
  return dbGet(
    db.select().from(schema.automationRuns).where(eq(schema.automationRuns.threadId, threadId)),
  );
}

/** The runs whose server stopped while it opened their issues, by `now` (ISO). */
export async function lostOpeningRuns(now: string) {
  const { automationRuns: runs } = schema;
  return dbAll(
    db
      .select()
      .from(runs)
      .where(and(eq(runs.status, 'opening'), lt(runs.checkDeadlineAt, now))),
  );
}

/** The threads of the runs asked for their answer again whose deadline passed by `now` (ISO). */
export async function overdueAnswers(now: string): Promise<string[]> {
  const { automationRuns: runs } = schema;
  const rows = await dbAll<{ threadId: string | null }>(
    db
      .select({ threadId: runs.threadId })
      .from(runs)
      .where(
        and(
          eq(runs.status, 'running'),
          isNotNull(runs.refusedReplyId),
          lt(runs.checkDeadlineAt, now),
        ),
      ),
  );
  return rows.flatMap(({ threadId }) => threadId ?? []);
}

/** Take a run of `lostOpeningRuns` over from the `lost` deadline to `next`. False when another process did. */
export async function takeOverOpening(id: string, lost: string, next: string): Promise<boolean> {
  const { automationRuns: runs } = schema;
  const rows = await dbAll<{ id: string }>(
    db
      .update(runs)
      .set({ checkDeadlineAt: next })
      .where(and(eq(runs.id, id), eq(runs.status, 'opening'), eq(runs.checkDeadlineAt, lost)))
      .returning({ id: runs.id }),
  );
  return rows.length > 0;
}
