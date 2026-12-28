/**
 * @domain subdomain: Workflow Runs
 * @domain subdomain-type: supporting
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * The stored workflow runs (openspec durable-workflow-runs, D2 and D4), and
 * the only writer of `workflow_runs`. Every status write is a compare-and-set
 * along `workflow-run-machine`, and every write of a driver names the lease it
 * holds, so a server that lost its run changes nothing.
 */
import {
  WORKFLOW_RUN_WRITTEN_FROM,
  type WorkflowRunState,
} from '@funny/shared/workflow-run-machine';
import { and, desc, eq, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';

import { db, dbAll, dbGet, dbRun } from '../../db/index.js';
import { threads, workflowRuns } from '../../db/schema.js';

export type WorkflowRunRow = typeof workflowRuns.$inferSelect;

export type NewWorkflowRun = Pick<
  WorkflowRunRow,
  | 'id'
  | 'userId'
  | 'projectId'
  | 'threadId'
  | 'workflowName'
  | 'definition'
  | 'digest'
  | 'inputs'
  | 'source'
  | 'createdAt'
>;

/** A driver's hold on a run. */
export interface RunLease {
  runId: string;
  owner: string;
}

/** The columns a list of runs shows: not the definition, which may be large. */
const LISTED = {
  id: workflowRuns.id,
  threadId: workflowRuns.threadId,
  projectId: workflowRuns.projectId,
  workflowName: workflowRuns.workflowName,
  status: workflowRuns.status,
  currentStep: workflowRuns.currentStep,
  waitReason: workflowRuns.waitReason,
  error: workflowRuns.error,
  createdAt: workflowRuns.createdAt,
  endedAt: workflowRuns.endedAt,
};

export type ListedWorkflowRun = Pick<WorkflowRunRow, keyof typeof LISTED>;

/** Runs a list answers with at most. */
const LIST_LIMIT = 100;

/**
 * Store a new working run, driven by `owner` from the start. False when the
 * thread already has one: the partial unique index refuses it.
 */
export async function insertRun(
  run: NewWorkflowRun,
  lease: { owner: string; expiresAt: number },
): Promise<boolean> {
  const rows = await dbAll<{ id: string }>(
    db
      .insert(workflowRuns)
      .values({
        ...run,
        status: 'running',
        leaseOwner: lease.owner,
        leaseExpiresAt: lease.expiresAt,
      })
      .onConflictDoNothing()
      .returning({ id: workflowRuns.id }),
  );
  return rows.length > 0;
}

export async function getRun(id: string): Promise<WorkflowRunRow | undefined> {
  return dbGet(db.select().from(workflowRuns).where(eq(workflowRuns.id, id)));
}

/** The one run of the thread that works, if any. */
export async function workingRunOf(threadId: string): Promise<ListedWorkflowRun | undefined> {
  return dbGet(
    db
      .select(LISTED)
      .from(workflowRuns)
      .where(and(eq(workflowRuns.threadId, threadId), eq(workflowRuns.status, 'running'))),
  );
}

export type TitledWorkflowRun = ListedWorkflowRun & { threadTitle: string };

/** The user's runs in a project: the working ones, then the newest. */
export async function listRuns(projectId: string, userId: string): Promise<TitledWorkflowRun[]> {
  return dbAll(
    db
      .select({ ...LISTED, threadTitle: threads.title })
      .from(workflowRuns)
      .innerJoin(threads, eq(threads.id, workflowRuns.threadId))
      .where(and(eq(workflowRuns.projectId, projectId), eq(workflowRuns.userId, userId)))
      .orderBy(
        // A run may wait for weeks: it stays in the list whatever ran since.
        sql`CASE WHEN ${workflowRuns.status} = 'running' THEN 0 ELSE 1 END`,
        desc(workflowRuns.createdAt),
      )
      .limit(LIST_LIMIT),
  );
}

// ── The driver's lease ──────────────────────────────────────

const abandoned = (now: number) =>
  and(
    eq(workflowRuns.status, 'running'),
    or(isNull(workflowRuns.leaseOwner), lt(workflowRuns.leaseExpiresAt, now)),
  );

/** Working runs nobody drives. */
export async function abandonedRuns(now: number): Promise<string[]> {
  const rows = await dbAll<{ id: string }>(
    db.select({ id: workflowRuns.id }).from(workflowRuns).where(abandoned(now)),
  );
  return rows.map((row) => row.id);
}

/** Take a run nobody drives. Of two servers that try, one gets the row. */
export async function takeRun(
  { runId, owner }: RunLease,
  now: number,
  expiresAt: number,
): Promise<WorkflowRunRow | undefined> {
  const rows = await dbAll<WorkflowRunRow>(
    db
      .update(workflowRuns)
      .set({ leaseOwner: owner, leaseExpiresAt: expiresAt })
      .where(and(eq(workflowRuns.id, runId), abandoned(now)))
      .returning(),
  );
  return rows[0];
}

const heldBy = ({ runId, owner }: RunLease) =>
  and(
    eq(workflowRuns.id, runId),
    eq(workflowRuns.leaseOwner, owner),
    eq(workflowRuns.status, 'running'),
  );

/**
 * Write what the driver knows of its run, or renew its lease. False when the
 * run is not its own any more: ended, or taken by another server.
 */
export async function updateHeldRun(
  lease: RunLease,
  changes: Partial<Pick<WorkflowRunRow, 'currentStep' | 'waitReason' | 'leaseExpiresAt'>>,
): Promise<boolean> {
  const rows = await dbAll<{ id: string }>(
    db.update(workflowRuns).set(changes).where(heldBy(lease)).returning({ id: workflowRuns.id }),
  );
  return rows.length > 0;
}

/** Whether the driver still holds its run. */
export async function holdsRun(lease: RunLease): Promise<boolean> {
  const row = await dbGet<{ id: string }>(
    db.select({ id: workflowRuns.id }).from(workflowRuns).where(heldBy(lease)),
  );
  return row !== undefined;
}

/** Let go of a working run, so another server takes it at its next sweep. */
export async function releaseRun(lease: RunLease): Promise<void> {
  await dbRun(
    db.update(workflowRuns).set({ leaseOwner: null, leaseExpiresAt: null }).where(heldBy(lease)),
  );
}

// ── Ends and resumes ────────────────────────────────────────

type EndState = Exclude<WorkflowRunState, 'running'>;

/** End a run: as its driver (`owner`), or for its user, who needs no lease. False when it ended already. */
export async function endRun(
  { runId, owner }: { runId: string; owner?: string },
  to: EndState,
  endedAt: number,
  error?: string,
): Promise<boolean> {
  const rows = await dbAll<{ id: string }>(
    db
      .update(workflowRuns)
      .set({
        status: to,
        error: error ?? null,
        endedAt,
        waitReason: null,
        leaseOwner: null,
        leaseExpiresAt: null,
      })
      .where(
        and(
          eq(workflowRuns.id, runId),
          inArray(workflowRuns.status, [...WORKFLOW_RUN_WRITTEN_FROM[to]]),
          owner === undefined ? undefined : eq(workflowRuns.leaseOwner, owner),
        ),
      )
      .returning({ id: workflowRuns.id }),
  );
  return rows.length > 0;
}

/**
 * Make a failed run work again, driven by `owner`. Undefined when it is not
 * failed. Throws when the thread has another working run (the partial unique
 * index): ask `workingRunOf` first, and again after a throw.
 */
export async function reopenRun(
  { runId, owner }: RunLease,
  expiresAt: number,
): Promise<WorkflowRunRow | undefined> {
  const rows = await dbAll<WorkflowRunRow>(
    db
      .update(workflowRuns)
      .set({
        status: 'running',
        error: null,
        endedAt: null,
        leaseOwner: owner,
        leaseExpiresAt: expiresAt,
      })
      .where(
        and(
          eq(workflowRuns.id, runId),
          inArray(workflowRuns.status, [...WORKFLOW_RUN_WRITTEN_FROM.running]),
        ),
      )
      .returning(),
  );
  return rows[0];
}

/** Delete runs that ended before `cutoff`, with their steps and approvals. */
export async function deleteRunsEndedBefore(cutoff: number): Promise<number> {
  const rows = await dbAll<{ id: string }>(
    db
      .delete(workflowRuns)
      .where(and(ne(workflowRuns.status, 'running'), lt(workflowRuns.endedAt, cutoff)))
      .returning({ id: workflowRuns.id }),
  );
  return rows.length;
}
