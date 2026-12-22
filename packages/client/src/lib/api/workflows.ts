import { THREAD_CONTEXT_HEADER } from '@funny/shared/thread-context';
import type {
  WorkflowCancelResponse,
  WorkflowDefinitionResponse,
  WorkflowListResponse,
  WorkflowRunResponse,
  WorkflowSaveResponse,
  WorkflowValidateResponse,
} from '@funny/shared/types/workflows';

import type { WorkflowRunInputs } from '@/lib/workflow-invocation';

import { request, requestInThread } from './_core';

export const workflowsApi = {
  listWorkflows: (projectId: string) =>
    request<WorkflowListResponse>(`/workflows?projectId=${encodeURIComponent(projectId)}`),
  getWorkflow: (projectId: string, name: string) =>
    request<WorkflowDefinitionResponse>(
      `/workflows/${encodeURIComponent(name)}?projectId=${encodeURIComponent(projectId)}`,
    ),
  /** The workflow as the thread's own checkout has it: what a run there executes. */
  getThreadWorkflow: (thread: { id: string; projectId: string }, name: string) =>
    request<WorkflowDefinitionResponse>(
      `/workflows/${encodeURIComponent(name)}?projectId=${encodeURIComponent(thread.projectId)}&threadId=${encodeURIComponent(thread.id)}`,
    ),
  validateWorkflow: (yaml: string) =>
    request<WorkflowValidateResponse>('/workflows/validate', {
      method: 'POST',
      body: JSON.stringify({ yaml }),
    }),
  saveWorkflow: (projectId: string, name: string, yaml: string) =>
    request<WorkflowSaveResponse>(`/workflows/${encodeURIComponent(name)}`, {
      method: 'PUT',
      body: JSON.stringify({ projectId, yaml }),
    }),
  runWorkflow: (
    name: string,
    body: { threadId: string; prompt?: string; inputs?: WorkflowRunInputs; digest?: string },
  ) =>
    request<WorkflowRunResponse>(`/workflows/${encodeURIComponent(name)}/run`, {
      method: 'POST',
      // Where the thread runs: a sandbox thread's workflow goes to its sandbox.
      headers: { [THREAD_CONTEXT_HEADER]: body.threadId },
      body: JSON.stringify(body),
    }),
  cancelWorkflowRun: (runId: string) =>
    requestInThread<WorkflowCancelResponse>(`/workflows/runs/${encodeURIComponent(runId)}/cancel`, {
      method: 'POST',
    }),
};
