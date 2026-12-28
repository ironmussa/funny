// ── Workflow runs (openspec durable-workflow-runs) ─────────────
// Re-exported from `../schema.sqlite.js`.
import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

import { threads } from './runtime-tables.js';

/** A workflow run on a thread. Its states are in `workflow-run-machine.ts`; times are epoch ms. */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const workflowRuns = sqliteTable(
  'workflow_runs',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
    projectId: text('project_id').notNull(),
    threadId: text('thread_id')
      .notNull()
      .references(() => threads.id, { onDelete: 'cascade' }),
    workflowName: text('workflow_name').notNull(),
    /** JSON `WorkflowBundle`: what the run executes, whatever its files become. */
    definition: text('definition').notNull(),
    digest: text('digest').notNull(),
    /** JSON object. */
    inputs: text('inputs').notNull(),
    status: text('status').notNull(),
    currentStep: text('current_step'),
    /** Why no step moves on, when it is not an approval (the runner is offline). */
    waitReason: text('wait_reason'),
    error: text('error'),
    /** What started it: `manual`. */
    source: text('source').notNull(),
    /** The server process that drives it. */
    leaseOwner: text('lease_owner'),
    leaseExpiresAt: integer('lease_expires_at'),
    createdAt: integer('created_at').notNull(),
    endedAt: integer('ended_at'),
  },
  (t) => [
    uniqueIndex('workflow_runs_one_working')
      .on(t.threadId)
      .where(sql`status = 'running'`),
    index('workflow_runs_project').on(t.projectId, t.userId, t.createdAt),
  ],
);

/**
 * The journal of workflow runs: the columns of `workflow_node_executions`. An
 * execution of a called workflow keeps the root run's id, with
 * `<calling node>/<visit>/` before its node id.
 */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const workflowRunExecutions = sqliteTable(
  'workflow_run_executions',
  {
    runId: text('run_id')
      .notNull()
      .references(() => workflowRuns.id, { onDelete: 'cascade' }),
    nodeId: text('node_id').notNull(),
    visit: text('visit').notNull(),
    attempt: integer('attempt').notNull(),
    status: text('status').notNull(),
    output: text('output'),
    error: text('error'),
    data: text('data'),
    startedAt: integer('started_at').notNull(),
    finishedAt: integer('finished_at'),
  },
  (t) => [primaryKey({ columns: [t.runId, t.nodeId, t.visit, t.attempt] })],
);

/** An approval step of a run: one question, answered once (`workflow-run-machine.ts`). */
// Dialect mirror: schema.pg.ts and schema.sqlite.ts must declare the same columns.
// fallow-ignore-next-line code-duplication
export const workflowRunApprovals = sqliteTable(
  'workflow_run_approvals',
  {
    id: text('id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => workflowRuns.id, { onDelete: 'cascade' }),
    nodeId: text('node_id').notNull(),
    visit: text('visit').notNull(),
    /** The attempt of the step that asked: a restart keeps it, a resumed run asks anew. */
    attempt: integer('attempt').notNull(),
    message: text('message').notNull(),
    captureResponse: integer('capture_response').notNull(),
    status: text('status').notNull(),
    response: text('response'),
    deadline: integer('deadline'),
    createdAt: integer('created_at').notNull(),
    answeredAt: integer('answered_at'),
  },
  (t) => [uniqueIndex('workflow_run_approvals_question').on(t.runId, t.nodeId, t.visit, t.attempt)],
);
