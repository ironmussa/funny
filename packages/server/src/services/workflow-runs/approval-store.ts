/**
 * @domain subdomain: Workflow Runs
 * @domain subdomain-type: supporting
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * The questions of approval steps (openspec durable-workflow-runs, D7), and the
 * only writer of `workflow_run_approvals`. A question is answered once: every
 * status write is a compare-and-set along the approval machine.
 */
import {
  WORKFLOW_APPROVAL_WRITTEN_FROM,
  type WorkflowApprovalState,
} from '@funny/shared/workflow-run-machine';
import { and, asc, eq, inArray } from 'drizzle-orm';

import { db, dbAll, dbGet, dbRun } from '../../db/index.js';
import { workflowRunApprovals, workflowRuns } from '../../db/schema.js';

export type ApprovalRow = typeof workflowRunApprovals.$inferSelect;
export type NewApproval = Omit<ApprovalRow, 'status' | 'response' | 'answeredAt'>;

/** Store a question. False when it was stored before. */
export async function insertApproval(approval: NewApproval): Promise<boolean> {
  const rows = await dbAll<{ id: string }>(
    db
      .insert(workflowRunApprovals)
      .values({ ...approval, status: 'open' })
      .onConflictDoNothing()
      .returning({ id: workflowRunApprovals.id }),
  );
  if (rows.length > 0) {
    void notifyPulseForWorkflowApproval(approval.runId, approval.id, approval.message, false);
  }
  return rows.length > 0;
}

export async function getApproval(id: string): Promise<ApprovalRow | undefined> {
  return dbGet(db.select().from(workflowRunApprovals).where(eq(workflowRunApprovals.id, id)));
}

/** End a question. False when it has an answer, or closed. */
export async function settleApproval(
  id: string,
  to: Exclude<WorkflowApprovalState, 'open'>,
  answeredAt: number,
  response?: string,
): Promise<boolean> {
  const rows = await dbAll<{ id: string; runId: string; message: string }>(
    db
      .update(workflowRunApprovals)
      .set({ status: to, answeredAt, response: response ?? null })
      .where(
        and(
          eq(workflowRunApprovals.id, id),
          inArray(workflowRunApprovals.status, [...WORKFLOW_APPROVAL_WRITTEN_FROM[to]]),
        ),
      )
      .returning({
        id: workflowRunApprovals.id,
        runId: workflowRunApprovals.runId,
        message: workflowRunApprovals.message,
      }),
  );
  const settled = rows[0];
  if (settled) {
    void notifyPulseForWorkflowApproval(settled.runId, settled.id, settled.message, true);
  }
  return rows.length > 0;
}

async function notifyPulseForWorkflowApproval(
  runId: string,
  approvalId: string,
  message: string,
  resolved: boolean,
): Promise<void> {
  const run = await dbGet<typeof workflowRuns.$inferSelect>(
    db.select().from(workflowRuns).where(eq(workflowRuns.id, runId)).limit(1),
  );
  if (!run?.userId) return;
  const { notifyPulseWorkflowApproval } = await import('../pulse/index.js');
  notifyPulseWorkflowApproval({
    userId: run.userId,
    approvalId,
    projectId: run.projectId ?? null,
    threadId: run.threadId ?? null,
    title: `Workflow: ${run.workflowName}`,
    message,
    resolved,
  });
}

/** Close what an ended run still asks. */
export async function closeApprovalsOf(runId: string, now: number): Promise<void> {
  await dbRun(
    db
      .update(workflowRunApprovals)
      .set({ status: 'closed', answeredAt: now })
      .where(
        and(
          eq(workflowRunApprovals.runId, runId),
          inArray(workflowRunApprovals.status, [...WORKFLOW_APPROVAL_WRITTEN_FROM.closed]),
        ),
      ),
  );
}

const ASKED = {
  id: workflowRunApprovals.id,
  runId: workflowRunApprovals.runId,
  nodeId: workflowRunApprovals.nodeId,
  message: workflowRunApprovals.message,
  captureResponse: workflowRunApprovals.captureResponse,
  deadline: workflowRunApprovals.deadline,
  createdAt: workflowRunApprovals.createdAt,
  threadId: workflowRuns.threadId,
  projectId: workflowRuns.projectId,
  workflowName: workflowRuns.workflowName,
};

/** An open question with the run that asks it. */
export type AskedApproval = Pick<
  ApprovalRow,
  'id' | 'runId' | 'nodeId' | 'message' | 'captureResponse' | 'deadline' | 'createdAt'
> &
  Pick<typeof workflowRuns.$inferSelect, 'threadId' | 'projectId' | 'workflowName'>;

/** What the user's working runs ask, in every project, the oldest first. */
export async function openApprovalsOf(userId: string): Promise<AskedApproval[]> {
  return dbAll<AskedApproval>(
    db
      .select(ASKED)
      .from(workflowRunApprovals)
      .innerJoin(workflowRuns, eq(workflowRuns.id, workflowRunApprovals.runId))
      .where(
        and(
          eq(workflowRuns.userId, userId),
          eq(workflowRuns.status, 'running'),
          eq(workflowRunApprovals.status, 'open'),
        ),
      )
      .orderBy(asc(workflowRunApprovals.createdAt)),
  );
}
