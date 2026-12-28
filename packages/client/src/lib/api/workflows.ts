import type {
  WorkflowDefinitionResponse,
  WorkflowListResponse,
  WorkflowSaveResponse,
  WorkflowValidateResponse,
} from '@funny/shared/types/workflows';

import { request } from './_core';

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
};
