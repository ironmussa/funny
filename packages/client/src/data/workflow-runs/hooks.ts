import type {
  WorkflowApproval,
  WorkflowRunDetail,
  WorkflowRunSummary,
} from '@funny/shared/contracts/workflow-runs';
import { useMemo } from 'react';

import { useDataQuery } from '../hooks';
import {
  NO_WORKFLOW_RUN,
  workflowApprovalsQuery,
  workflowRunQuery,
  workflowRunsQuery,
} from './queries';

const NONE: WorkflowApproval[] = [];

/** The caller's runs in a project, those that wait for them first; `undefined` while loading. */
export function useWorkflowRuns(projectId: string): WorkflowRunSummary[] | undefined {
  return useDataQuery(workflowRunsQuery(projectId)).data;
}

interface ShownWorkflowRun {
  run: WorkflowRunDetail | undefined;
  failed: boolean;
}

/** One run with its steps; `run` is undefined while loading and when `failed`. */
export function useWorkflowRun(runId: string | null): ShownWorkflowRun {
  const { data, isError } = useDataQuery(runId ? workflowRunQuery(runId) : NO_WORKFLOW_RUN);
  return { run: data, failed: isError && data === undefined };
}

/** What the caller's runs ask now, in every project. */
export function useWorkflowApprovals(): WorkflowApproval[] {
  return useDataQuery(workflowApprovalsQuery).data ?? NONE;
}

/** What the run of one thread asks. */
export function useThreadWorkflowApprovals(threadId: string): WorkflowApproval[] {
  const open = useWorkflowApprovals();
  return useMemo(() => open.filter((approval) => approval.threadId === threadId), [open, threadId]);
}
