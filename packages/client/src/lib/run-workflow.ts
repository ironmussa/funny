import { WORKFLOW_DIFFERS } from '@funny/shared/types/workflows';
import type { TFunction } from 'i18next';

import { toast } from '@/components/ui/toast';
import { api } from '@/lib/api';

type RunBody = Parameters<typeof api.runWorkflow>[1];

/**
 * Runs a workflow on a thread and toasts the outcome; answers the run's id, or
 * null when it did not start. When the thread's checkout has another version of
 * the workflow than the one shown, the toast names its file and offers to run
 * that version: an agent may have written it.
 */
export async function runWorkflowOnThread(
  thread: { id: string; projectId: string },
  name: string,
  body: Omit<RunBody, 'threadId'>,
  t: TFunction,
  onStarted?: (runId: string) => void,
): Promise<string | null> {
  const result = await api.runWorkflow(name, { ...body, threadId: thread.id });
  if (result.isOk()) {
    toast.success(t('workflows.started'));
    onStarted?.(result.value.runId);
    return result.value.runId;
  }
  if (!('code' in result.error) || result.error.code !== WORKFLOW_DIFFERS) {
    toast.error(result.error.message);
    return null;
  }

  const own = await api.getThreadWorkflow(thread, name);
  if (own.isErr()) {
    toast.error(own.error.message);
    return null;
  }
  const { digest, filePath } = own.value.summary;
  toast.warning(t('workflows.differs', { name }), {
    description: filePath ?? t('workflows.differsBuiltIn'),
    duration: 30_000,
    action: {
      label: t('workflows.runThreadVersion'),
      onClick: () => void runWorkflowOnThread(thread, name, { ...body, digest }, t, onStarted),
    },
  });
  return null;
}
