import type { TFunction } from 'i18next';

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
  const body = buildWorkflowRunBody(invocation, refs);
  return (await runWorkflowOnThread(thread, invocation.workflowName, body, t)) !== null;
}
