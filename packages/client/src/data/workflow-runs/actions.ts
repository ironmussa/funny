/**
 * What the user does with a workflow run. Not optimistic: the server decides
 * (another tab may have answered or cancelled first), and every reader reads
 * again whatever it said.
 */
import type {
  StartWorkflowRunInput,
  WorkflowApproval,
} from '@funny/shared/contracts/workflow-runs';
import type { DomainError } from '@funny/shared/errors';
import type { ResultAsync } from 'neverthrow';

import { workflowRunsApi } from '@/lib/api/workflow-runs';
import { createClientLogger } from '@/lib/client-logger';

import { workflowRunsMayHaveChanged } from './queries';

const log = createClientLogger('workflow-runs');

function acted<T>(
  action: string,
  fields: { runId?: string; threadId?: string },
  result: ResultAsync<T, DomainError>,
): ResultAsync<T, DomainError> {
  return result
    .map((value) => {
      log.info('workflow run action', { action, ...fields });
      workflowRunsMayHaveChanged();
      return value;
    })
    .mapErr((error) => {
      log.warn('workflow run action refused', { action, ...fields, error: error.message });
      workflowRunsMayHaveChanged();
      return error;
    });
}

/** Ask for a run once; `preparing` while the thread's worktree is being made. */
export const requestWorkflowRun = (input: StartWorkflowRunInput) =>
  acted('start', { threadId: input.id }, workflowRunsApi.start(input));

export const cancelWorkflowRun = (runId: string) =>
  acted('cancel', { runId }, workflowRunsApi.cancel(runId));

export const resumeWorkflowRun = (runId: string) =>
  acted('resume', { runId }, workflowRunsApi.resume(runId));

export const answerWorkflowApproval = (
  { id, runId }: Pick<WorkflowApproval, 'id' | 'runId'>,
  decision: 'approved' | 'rejected',
  text?: string,
) =>
  acted(
    'answer',
    { runId },
    workflowRunsApi.answer({ id: runId, approvalId: id, decision, text: text || undefined }),
  );

/** The working run of a thread, read now. */
export const workingRunOfThread = (thread: { id: string; projectId: string }) =>
  workflowRunsApi
    .list(thread.projectId)
    .map((runs) => runs.find((run) => run.threadId === thread.id && run.status === 'running'));
