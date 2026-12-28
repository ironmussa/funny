import { WORKFLOW_RUN_WORKING } from '@funny/shared/contracts/workflow-runs';
import type { StartWorkflowRunInput } from '@funny/shared/contracts/workflow-runs';
import type { DomainError } from '@funny/shared/errors';
import { WORKFLOW_DIFFERS } from '@funny/shared/types/workflows';
import type { TFunction } from 'i18next';
import { err, ok, type Result } from 'neverthrow';

import { toast } from '@/components/ui/toast';
import {
  cancelWorkflowRun,
  requestWorkflowRun,
  workingRunOfThread,
} from '@/data/workflow-runs/actions';
import { api } from '@/lib/api';

/** Between two requests while the thread's worktree is being made. */
const PREPARING_RETRY_MS = 2_000;
/** A worktree's setup may install every dependency; after this the user starts it again. */
const PREPARING_LIMIT_MS = 30 * 60_000;
const CHOICE_TOAST_MS = 30_000;

type Thread = { id: string; projectId: string };
/** What the user asked for; without `digest` they were shown no definition. */
type RunRequest = Pick<StartWorkflowRunInput, 'prompt' | 'inputs'> & { digest?: string };

interface RunContext {
  thread: Thread;
  name: string;
  request: RunRequest;
  t: TFunction;
  onStarted?: (runId: string) => void;
}

/**
 * Runs a workflow on a thread and toasts the outcome; answers the run's id, or
 * null when it did not start. When the thread's checkout has another version of
 * the workflow than the one shown, the toast names its file and offers to run
 * that version: an agent may have written it.
 */
export async function runWorkflowOnThread(
  thread: Thread,
  name: string,
  request: RunRequest,
  t: TFunction,
  onStarted?: (runId: string) => void,
): Promise<string | null> {
  const context = { thread, name, request, t, onStarted };
  const { digest } = request;
  if (digest === undefined) return offerThreadVersion(context);

  const result = await startOncePrepared({ ...request, digest, id: thread.id, name }, t);
  if (result.isOk()) {
    toast.success(t('workflows.started'));
    onStarted?.(result.value);
    return result.value;
  }
  const { error } = result;
  const code = 'code' in error ? error.code : undefined;
  if (code === WORKFLOW_DIFFERS) return offerThreadVersion(context);
  if (code === WORKFLOW_RUN_WORKING) return offerCancel(context, error);
  toast.error(error.message);
  return null;
}

/** The started run's id, or why it did not start. */
async function startOncePrepared(
  input: StartWorkflowRunInput,
  t: TFunction,
): Promise<Result<string, DomainError>> {
  const end = Date.now() + PREPARING_LIMIT_MS;
  let told = false;
  while (Date.now() < end) {
    const result = await requestWorkflowRun(input);
    if (result.isErr()) return err(result.error);
    if (result.value.state === 'started') return ok(result.value.runId);
    if (!told) toast.info(t('workflows.preparing', { name: input.name }));
    told = true;
    await new Promise((resume) => setTimeout(resume, PREPARING_RETRY_MS));
  }
  return err({ type: 'INTERNAL', message: t('workflows.preparingTimedOut') });
}

async function offerThreadVersion({ thread, name, request, t, onStarted }: RunContext) {
  const own = await api.getThreadWorkflow(thread, name);
  if (own.isErr()) {
    toast.error(own.error.message);
    return null;
  }
  const { digest, filePath } = own.value.summary;
  if (!digest) {
    toast.error(t('workflows.runnerOutdated'));
    return null;
  }
  toast.warning(t('workflows.differs', { name }), {
    description: filePath ?? t('workflows.differsBuiltIn'),
    duration: CHOICE_TOAST_MS,
    action: {
      label: t('workflows.runThreadVersion'),
      onClick: () => void runWorkflowOnThread(thread, name, { ...request, digest }, t, onStarted),
    },
  });
  return null;
}

/** The thread's run still works: it can be cancelled from here. */
async function offerCancel({ thread, t }: RunContext, refusal: DomainError) {
  const working = (await workingRunOfThread(thread)).unwrapOr(undefined);
  toast.warning(refusal.message, {
    duration: CHOICE_TOAST_MS,
    action: working && {
      label: t('workflows.cancelRun'),
      onClick: () =>
        void cancelWorkflowRun(working.id).match(
          () => toast.success(t('workflows.cancelled')),
          (error) => toast.error(error.message),
        ),
    },
  });
  return null;
}
