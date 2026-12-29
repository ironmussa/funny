import type {
  WorkflowApproval,
  WorkflowRunDetail,
  WorkflowRunStep,
} from '@funny/shared/contracts/workflow-runs';

import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { workflowApprovalsQuery, workflowRunsQuery } from './queries';

/** Builders and seeding for tests and stories; overrides win. */

const CREATED = Date.parse('2026-12-28T10:00:00Z');

export const buildWorkflowApproval = (over: Partial<WorkflowApproval> = {}): WorkflowApproval => ({
  id: 'ap1',
  runId: 'r1',
  nodeId: 'confirm',
  message: 'Ship it?',
  captureResponse: false,
  deadline: null,
  createdAt: CREATED,
  threadId: 't1',
  projectId: 'p1',
  workflowName: 'ship',
  ...over,
});

export const buildWorkflowStep = (over: Partial<WorkflowRunStep> = {}): WorkflowRunStep => ({
  id: 'write',
  name: 'write',
  depth: 0,
  action: 'spawn_agent',
  status: 'pending',
  visits: 0,
  startedAt: null,
  finishedAt: null,
  error: null,
  output: null,
  threadIds: [],
  ...over,
});

/** A working run; an ended `status` gets an end. */
export function buildWorkflowRun(over: Partial<WorkflowRunDetail> = {}): WorkflowRunDetail {
  const ended = over.status !== undefined && over.status !== 'running';
  return {
    id: 'r1',
    threadId: 't1',
    threadTitle: 'Add the export button',
    projectId: 'p1',
    workflowName: 'ship',
    status: 'running',
    currentStep: null,
    waitReason: null,
    error: null,
    createdAt: CREATED,
    endedAt: ended ? CREATED + 184_000 : null,
    approvals: [],
    steps: [],
    ...over,
  };
}

export function seedWorkflowRuns(
  projectId: string,
  runs: WorkflowRunDetail[],
  layer: DataLayer = getDataLayer(),
): void {
  layer.queryClient.setQueryData(workflowRunsQuery(projectId).queryKey, runs);
  seedWorkflowApprovals(
    runs.flatMap(({ approvals }) => approvals),
    layer,
  );
}

export function seedWorkflowApprovals(
  approvals: WorkflowApproval[],
  layer: DataLayer = getDataLayer(),
): void {
  layer.queryClient.setQueryData(workflowApprovalsQuery.queryKey, approvals);
}
