import type { TFunction } from 'i18next';

import { fetchProjectWorkflows } from '@/data/workflows/queries';
import { runWorkflowOnThread } from '@/lib/run-workflow';
import type { FileRef, SymbolRef } from '@/lib/thread-payload';
import { buildWorkflowRunBody, type WorkflowInvocation } from '@/lib/workflow-invocation';

/**
 * Runs the `>>workflow` the prompt named on the thread, toasting the outcome.
 * Answers whether the workflow started.
 */
export async function startWorkflowInvocation(
  thread: { id: string; projectId: string },
  invocation: WorkflowInvocation,
  refs: { fileReferences?: FileRef[]; symbolReferences?: SymbolRef[] },
  t: TFunction,
): Promise<boolean> {
  const { workflowName } = invocation;
  // The project's definition is what the user was shown; one that only the thread's checkout has is offered.
  const shown = (await fetchProjectWorkflows(thread.projectId)).find(
    ({ name }) => name === workflowName,
  );
  const request = { ...buildWorkflowRunBody(invocation, refs), digest: shown?.digest };
  return (await runWorkflowOnThread(thread, workflowName, request, t)) !== null;
}
