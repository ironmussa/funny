/**
 * The caller's stored workflow runs (openspec durable-workflow-runs), over
 * tRPC. A run is its thread owner's only.
 */
import type {
  AnswerWorkflowApprovalInput,
  StartWorkflowRunInput,
} from '@funny/shared/contracts/workflow-runs';

import { trpc, trpcCall } from './_trpc';

const procedures = trpc.workflowRuns;

export const workflowRunsApi = {
  list: (projectId: string) => trpcCall(() => procedures.list.query({ projectId })),
  approvals: () => trpcCall(() => procedures.approvals.query()),
  get: (id: string) => trpcCall(() => procedures.get.query({ id })),
  start: (input: StartWorkflowRunInput) => trpcCall(() => procedures.start.mutate(input)),
  cancel: (id: string) => trpcCall(() => procedures.cancel.mutate({ id })),
  resume: (id: string) => trpcCall(() => procedures.resume.mutate({ id })),
  answer: (input: AnswerWorkflowApprovalInput) => trpcCall(() => procedures.answer.mutate(input)),
};
