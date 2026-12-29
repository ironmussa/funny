/**
 * @domain subdomain: Workflow Runs
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * An approval step of a workflow run (openspec durable-workflow-runs, D7): a
 * stored question that stays open across restarts until its owner answers it,
 * its deadline passes or its run ends. An answer given on this server wakes the
 * step at once; the poll sees one given on another.
 */
import {
  ApprovalTimeoutError,
  type ApprovalDecision,
  type RequestApprovalOpts,
} from '@funny/workflows/compiler';
import { nanoid } from 'nanoid';

import { getApproval, insertApproval, settleApproval, type ApprovalRow } from './approval-store.js';
import { storedNodeId } from './run-journal.js';
import { pause, STOPPED, type StepHost } from './step-host.js';
import { stepWork, type StepWork } from './step-work.js';

const POLL_MS = 3_000;

export async function runApprovalStep(
  host: StepHost,
  opts: RequestApprovalOpts,
): Promise<ApprovalDecision> {
  const { execution } = opts;
  if (!execution) throw new Error('This step has no execution to record its approval on');
  const work = stepWork(execution, 'try');
  const nodeId = storedNodeId(host.run.id, execution.runId, execution.nodeId);
  const id = work.current().approvalId ?? nanoid();
  if (work.current().approvalId === undefined) await work.save({ approvalId: id });
  const now = host.now();
  await insertApproval({
    id,
    runId: host.run.id,
    nodeId,
    visit: execution.visit,
    // A resumed run is a new start of the step, so it asks anew.
    attempt: execution.attempt,
    message: opts.message,
    captureResponse: opts.captureResponse ? 1 : 0,
    deadline: opts.timeoutMs === undefined ? null : now + opts.timeoutMs,
    createdAt: now,
  });
  host.asks(nodeId);
  const answered = await answerTo(host, work, id);
  return decisionOf(opts, answered);
}

/** Wait until the question is not open any more. */
async function answerTo(host: StepHost, work: StepWork, id: string): Promise<ApprovalRow> {
  for (;;) {
    const approval = await getApproval(id);
    if (!approval) throw new Error('The approval of this step no longer exists');
    if (approval.status !== 'open') return approval;
    if (work.signal.aborted) {
      if (!host.released()) await withdraw(host, work, id);
      throw new Error(STOPPED);
    }
    const left = (approval.deadline ?? Number.POSITIVE_INFINITY) - host.now();
    if (left <= 0) await settleApproval(id, 'expired', host.now());
    else await host.answerOf(id, Math.min(left, host.retryMs ?? POLL_MS), work.signal);
  }
}

/** The step's branch stopped: a resumed run asks again. */
async function withdraw(host: StepHost, work: StepWork, id: string): Promise<void> {
  await work.abandon();
  await settleApproval(id, 'closed', host.now());
}

function decisionOf(opts: RequestApprovalOpts, approval: ApprovalRow): ApprovalDecision {
  if (approval.status === 'approved') {
    return { decision: 'approve', comment: approval.response ?? undefined };
  }
  if (approval.status === 'rejected') {
    return { decision: 'reject', reason: approval.response ?? '' };
  }
  if (approval.status === 'expired') {
    throw new ApprovalTimeoutError(opts.gateId, opts.timeoutMs ?? 0);
  }
  throw new Error(STOPPED);
}

/** Wakes the steps of this process that wait for an answer. */
export function createAnswerBell() {
  const waiting = new Map<string, () => void>();
  return {
    ring: (approvalId: string): void => waiting.get(approvalId)?.(),
    /** Resolves when `approvalId` is answered here, after `ms`, or when `signal` aborts. */
    async wait(approvalId: string, ms: number, signal: AbortSignal): Promise<void> {
      const rung = new AbortController();
      waiting.set(approvalId, () => rung.abort());
      await pause(ms, AbortSignal.any([signal, rung.signal]));
      waiting.delete(approvalId);
    },
  };
}
