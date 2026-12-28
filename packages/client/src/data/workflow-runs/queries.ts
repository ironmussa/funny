/**
 * The caller's workflow runs (openspec durable-workflow-runs, D10): a project's
 * list, one run with its steps, and what the runs ask in every project. The
 * server stores them, so a reload reads what a run did so far; its events only
 * say that something changed, and every reader shown then reads again.
 */
import type {
  WorkflowApproval,
  WorkflowRunDetail,
  WorkflowRunSummary,
} from '@funny/shared/contracts/workflow-runs';

import { workflowRunsApi } from '@/lib/api/workflow-runs';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

const ROOT = 'workflow-runs';
const STALE_MS = 30_000;

/**
 * Events of one burst (parallel steps, a step's end and the next one's start)
 * cause one read. It is longer than `SHARED_GET_WINDOW_MS`, so that read never
 * shares the answer of one that started before the event.
 */
const RUN_CHANGES_WAIT_MS = 150;

export function workflowRunsQuery(projectId: string) {
  return {
    queryKey: [ROOT, 'list', projectId] as const,
    queryFn: (): Promise<WorkflowRunSummary[]> => unwrapResult(workflowRunsApi.list(projectId)),
    staleTime: STALE_MS,
  };
}

export function workflowRunQuery(runId: string) {
  return {
    queryKey: [ROOT, 'run', runId] as const,
    queryFn: (): Promise<WorkflowRunDetail> => unwrapResult(workflowRunsApi.get(runId)),
    staleTime: STALE_MS,
  };
}

/** What a view that shows no run reads: never fetched. */
export const NO_WORKFLOW_RUN = {
  queryKey: [ROOT, 'run', 'none'] as const,
  queryFn: (): Promise<WorkflowRunDetail> => Promise.reject(new Error('No run is shown')),
  enabled: false,
};

export const workflowApprovalsQuery = {
  queryKey: [ROOT, 'approvals'] as const,
  queryFn: (): Promise<WorkflowApproval[]> => unwrapResult(workflowRunsApi.approvals()),
  staleTime: STALE_MS,
};

/** Every reader of a run reads again: after an action of the user on one. */
export function workflowRunsMayHaveChanged(layer: DataLayer = getDataLayer()): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({ queryKey: [ROOT] });
}

interface PendingRead {
  timer?: ReturnType<typeof setTimeout>;
}

/** Apply `workflow:node_state` and `workflow:run_changed`. */
export function applyWorkflowRunEvent(layer: DataLayer = getDataLayer()): void {
  if (layer.disposed) return;
  const wait = layer.own('workflow-run-events', () => {
    const value: PendingRead = {};
    return { value, dispose: () => clearTimeout(value.timer) };
  });
  // Not pushed back by later events: a run that never pauses still shows.
  wait.timer ??= setTimeout(() => {
    wait.timer = undefined;
    workflowRunsMayHaveChanged(layer);
  }, RUN_CHANGES_WAIT_MS);
}
