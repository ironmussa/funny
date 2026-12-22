/**
 * @domain subdomain: Jobs
 * @domain subdomain-type: supporting
 * @domain type: repository
 * @domain layer: infrastructure
 * @domain depends: Database
 *
 * DB-agnostic repository for agent jobs (funny-owned detached background
 * processes launched via funny_run_command). The runtime's `agent-job-manager`
 * derives status from the exitfile + pid liveness; this repository is the
 * durable record.
 *
 * Errors propagate as thrown exceptions; service-layer callers wrap with
 * `Result.fromThrowable` per CLAUDE.md's neverthrow boundary mandate.
 */

import { and, eq, inArray } from 'drizzle-orm';

import { JOB_STATUS_WRITTEN_FROM } from '../job-machine.js';
import type { Job, JobKind, JobStatus } from '../types.js';
import type { RepoDeps } from './deps.js';
import { updateWithStatusGuard } from './guarded-status-update.js';

export type JobRepositoryDeps = RepoDeps;

/** A row is the shared `Job` type: the columns map one to one. */
export type JobRow = Job;

export interface JobPatch {
  pid?: number | null;
  status?: JobStatus;
  exitCode?: number | null;
  /** Only ever to `service`: a command the user stopped waiting for. */
  kind?: JobKind;
  updatedAt?: string;
}

export function createJobRepository(deps: JobRepositoryDeps) {
  const { db, schema, dbAll, dbGet, dbRun } = deps;
  const table = schema.jobs;

  async function insert(row: JobRow): Promise<JobRow> {
    await dbRun(db.insert(table).values(row));
    return row;
  }

  async function getById(id: string): Promise<JobRow | undefined> {
    return dbGet<JobRow>(db.select().from(table).where(eq(table.id, id)));
  }

  /**
   * Running jobs, optionally scoped to one runner's user (isolation boundary).
   * Used by the scanner to poll for completion.
   */
  async function listRunning(userId?: string): Promise<JobRow[]> {
    const cond = userId
      ? and(eq(table.status, 'running'), eq(table.userId, userId))
      : eq(table.status, 'running');
    return dbAll<JobRow>(db.select().from(table).where(cond));
  }

  async function listByUser(userId: string): Promise<JobRow[]> {
    return dbAll<JobRow>(db.select().from(table).where(eq(table.userId, userId)));
  }

  /**
   * Patch a job. A status in the patch is written only from a status the
   * job machine allows; false means nothing was written.
   */
  function update(id: string, patch: JobPatch): Promise<boolean> {
    return updateWithStatusGuard(deps, table, id, patch, JOB_STATUS_WRITTEN_FROM);
  }

  /** End a thread's running jobs as `killed`: the machine they ran on is gone. */
  async function killRunningByThread(threadId: string): Promise<void> {
    await dbRun(
      db
        .update(table)
        .set({ status: 'killed', updatedAt: new Date().toISOString() })
        .where(
          and(eq(table.threadId, threadId), inArray(table.status, JOB_STATUS_WRITTEN_FROM.killed)),
        ),
    );
  }

  async function deleteByThread(threadId: string): Promise<void> {
    await dbRun(db.delete(table).where(eq(table.threadId, threadId)));
  }

  return { insert, getById, listRunning, listByUser, update, killRunningByThread, deleteByThread };
}

export type JobRepository = ReturnType<typeof createJobRepository>;
