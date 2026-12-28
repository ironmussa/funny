import { setup } from 'xstate';

import { statusWriteGuards } from './status-transitions.js';

/** The events the run machine accepts. */
interface WorkflowRunMachineTypes {
  events: { type: 'COMPLETE' | 'FAIL' | 'CANCEL' | 'RESUME' };
}

export type WorkflowRunState = 'running' | 'completed' | 'failed' | 'cancelled';

/**
 * A stored workflow run (openspec durable-workflow-runs, D4). Enforced by
 * `server/src/services/workflow-runs/run-store.ts` on every status write.
 *
 *   running ──COMPLETE──▶ completed
 *   running ──FAIL──▶ failed          (a step failed, or its owner may no longer work here)
 *   running ──CANCEL──▶ cancelled     (its owner cancelled it, or its thread was archived)
 *   failed ──RESUME──▶ running        (its owner resumed it: finished steps are kept)
 *
 * Waiting is not a state: with parallel branches a run can wait for a person
 * and work at once.
 */
const workflowRunMachine = setup({
  // SAFETY: xstate's `types` is a type-only carrier; the empty object is never read at runtime.
  types: {} as WorkflowRunMachineTypes,
}).createMachine({
  id: 'workflowRun',
  initial: 'running',
  states: {
    running: { on: { COMPLETE: 'completed', FAIL: 'failed', CANCEL: 'cancelled' } },
    completed: { type: 'final' },
    failed: { on: { RESUME: 'running' } },
    cancelled: { type: 'final' },
  },
});

/** The states each run state may be written from. */
export const WORKFLOW_RUN_WRITTEN_FROM = statusWriteGuards<WorkflowRunState>(workflowRunMachine);

/** The events the approval machine accepts. */
interface WorkflowApprovalMachineTypes {
  events: { type: 'APPROVE' | 'REJECT' | 'EXPIRE' | 'CLOSE' };
}

export type WorkflowApprovalState = 'open' | 'approved' | 'rejected' | 'expired' | 'closed';

/**
 * An approval step of a run (D7). Enforced by
 * `server/src/services/workflow-runs/approval-store.ts`.
 *
 *   open ──APPROVE──▶ approved
 *   open ──REJECT──▶ rejected
 *   open ──EXPIRE──▶ expired     (its deadline passed)
 *   open ──CLOSE──▶ closed       (its run ended)
 */
const workflowApprovalMachine = setup({
  // SAFETY: xstate's `types` is a type-only carrier; the empty object is never read at runtime.
  types: {} as WorkflowApprovalMachineTypes,
}).createMachine({
  id: 'workflowApproval',
  initial: 'open',
  states: {
    open: { on: { APPROVE: 'approved', REJECT: 'rejected', EXPIRE: 'expired', CLOSE: 'closed' } },
    approved: { type: 'final' },
    rejected: { type: 'final' },
    expired: { type: 'final' },
    closed: { type: 'final' },
  },
});

/** The states each approval state may be written from. */
export const WORKFLOW_APPROVAL_WRITTEN_FROM =
  statusWriteGuards<WorkflowApprovalState>(workflowApprovalMachine);
