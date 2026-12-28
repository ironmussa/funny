/**
 * @domain subdomain: Workflow Runs
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * Starting, cancelling and resuming a workflow run for its owner (openspec
 * durable-workflow-runs, D3 and D4). Nothing is stored for a start that is
 * refused. The caller checked that the user owns the thread or the run.
 */
import type { JsonObject } from '@funny/shared/json';
import { WORKFLOW_DIFFERS } from '@funny/shared/types/workflows';
import { openWorkflowBundle, type OpenedBundle, type ParsedNode } from '@funny/workflows';
import { nanoid } from 'nanoid';
import { err, ok, type Result } from 'neverthrow';

import type { threads } from '../../db/schema.js';
import { getApproval, settleApproval } from './approval-store.js';
import { compileBundle, NO_ACCESS, type RunDriver } from './run-driver.js';
import { runInputs } from './run-inputs.js';
import { workingRunOf, type WorkflowRunRow } from './run-store.js';
import type { RunnerGateway } from './runner-gateway.js';

export interface RunControlDeps {
  driver: Pick<RunDriver, 'start' | 'resume' | 'cancel' | 'answered'>;
  runner: Pick<RunnerGateway, 'readBundle'>;
  mayStartWork(userId: string, projectId: string): Promise<boolean>;
  now?: () => number;
}

/** A thread as a run's start reads it. */
export type RunThread = Pick<
  typeof threads.$inferSelect,
  | 'id'
  | 'userId'
  | 'projectId'
  | 'archived'
  | 'readOnly'
  | 'isScratch'
  | 'runtime'
  | 'provider'
  | 'createdBy'
  | 'initialPrompt'
  | 'title'
>;

export interface StartRunRequest {
  name: string;
  /** The definition its owner was shown (`WorkflowSummary.digest`). */
  digest: string;
  prompt?: string;
  inputs?: JsonObject;
}

type StartedRun =
  | { state: 'started'; runId: string }
  /** The thread's worktree is being made: ask again. */
  | { state: 'preparing' };

export interface RunRefusal {
  status: 400 | 403 | 404 | 409 | 502;
  message: string;
  code?: string;
}

/** The `code` of a start refused because the thread has a working run. */
const WORKING = 'workflow-run-working';

/** The `code` of an answer to an approval that is not open any more. */
const ANSWERED = 'workflow-approval-answered';

export interface ApprovalAnswer {
  approvalId: string;
  decision: 'approved' | 'rejected';
  /** The comment of an approval, or why it was rejected. */
  text?: string;
}

/** Why an approval takes no answer. */
async function settledAs(approvalId: string, late: boolean): Promise<string> {
  const status = (await getApproval(approvalId))?.status;
  if (status === 'approved') return 'This was already approved.';
  if (status === 'rejected') return 'This was already rejected.';
  if (status === 'expired' || late) return 'The time to answer this has passed.';
  return 'The run that asked this has ended.';
}

const refusal = (status: RunRefusal['status'], message: string, code?: string): RunRefusal =>
  code === undefined ? { status, message } : { status, message, code };

/** Why no workflow runs on this thread, or null. */
function threadProblem(thread: RunThread): string | null {
  if (thread.archived) return 'This thread is archived. Unarchive it to run a workflow on it.';
  if (thread.readOnly) return 'This thread is read-only: no workflow runs on it.';
  if (thread.provider === 'external' || thread.createdBy === 'external') {
    return 'This is an external session: no workflow runs on it.';
  }
  if (thread.isScratch || !thread.projectId) {
    return 'A scratch thread has no project: no workflow runs on it.';
  }
  if (thread.runtime === 'sandbox') return 'Workflows do not run on sandbox threads yet.';
  return null;
}

/** Actions only the issue factory has. */
const FACTORY_ACTIONS = [
  'wait_ci',
  'merge',
  'regression_proof',
  'triage',
  'spec',
  'review',
  'integrate',
] as const satisfies ReadonlyArray<keyof ParsedNode>;

function factoryStep({ ordered }: OpenedBundle): string | undefined {
  for (const { nodes } of ordered) {
    for (const node of nodes) {
      const action = FACTORY_ACTIONS.find((name) => node[name] !== undefined);
      if (action) return `Step "${node.id}" uses ${action}, which runs only in the issue factory.`;
    }
  }
  return undefined;
}

const PREPARING = { state: 'preparing' } as const;

export type RunControl = ReturnType<typeof createRunControl>;

export function createRunControl(deps: RunControlDeps) {
  const { driver, runner } = deps;
  const now = deps.now ?? Date.now;

  const alreadyWorking = async (threadId: string): Promise<RunRefusal | null> => {
    const working = await workingRunOf(threadId);
    return working
      ? refusal(
          409,
          `The workflow "${working.workflowName}" is still working on this thread. Cancel it to start another.`,
          WORKING,
        )
      : null;
  };

  /** Why no run of this owner may work on the thread now, or null. */
  async function startRefusal(
    thread: RunThread,
    { userId, projectId }: { userId: string; projectId: string | null },
  ): Promise<RunRefusal | null> {
    const problem = threadProblem(thread);
    if (problem || !projectId) return refusal(400, problem ?? 'No project');
    if (!(await deps.mayStartWork(userId, projectId))) return refusal(403, NO_ACCESS);
    return alreadyWorking(thread.id);
  }

  /** The definition in the thread's checkout, when it is the one its owner was shown. */
  async function definitionOf(
    thread: RunThread,
    { name, digest }: StartRunRequest,
  ): Promise<Result<OpenedBundle | typeof PREPARING, RunRefusal>> {
    const answer = await runner.readBundle(thread.userId, thread.id, name);
    if (answer.isErr()) {
      return err(
        answer.error.kind === 'refused'
          ? refusal(400, answer.error.message)
          : refusal(502, 'Your runner is not connected.'),
      );
    }
    if (answer.value.state === 'preparing') return ok(PREPARING);
    const opened = openWorkflowBundle(answer.value.bundle);
    if (!opened.ok) return err(refusal(400, opened.error));
    if (opened.opened.digest !== digest) {
      const message = `This thread's checkout has its own version of the workflow "${name}" (${answer.value.filePath})`;
      return err(refusal(409, message, WORKFLOW_DIFFERS));
    }
    const problem = factoryStep(opened.opened) ?? compileProblem(opened.opened);
    return problem ? err(refusal(400, problem)) : ok(opened.opened);
  }

  return {
    /** Answer what a run asks, once. */
    async answer(
      run: WorkflowRunRow,
      { approvalId, decision, text }: ApprovalAnswer,
    ): Promise<Result<void, RunRefusal>> {
      const approval = await getApproval(approvalId);
      if (!approval || approval.runId !== run.id) return err(refusal(404, 'Approval not found'));
      const { deadline } = approval;
      const late = deadline !== null && deadline <= now();
      const answered =
        run.status === 'running' &&
        !late &&
        (await settleApproval(approvalId, decision, now(), text?.trim() || undefined));
      if (!answered) return err(refusal(409, await settledAs(approvalId, late), ANSWERED));
      driver.answered(approvalId);
      return ok(undefined);
    },

    async start(
      thread: RunThread,
      request: StartRunRequest,
    ): Promise<Result<StartedRun, RunRefusal>> {
      const refused = await startRefusal(thread, thread);
      if (refused) return err(refused);
      const { projectId } = thread;
      if (!projectId) return err(refusal(400, 'No project'));

      const definition = await definitionOf(thread, request);
      if (definition.isErr()) return err(definition.error);
      if ('state' in definition.value) return ok(definition.value);
      const { bundle, digest, workflow } = definition.value;
      const inputs = runInputs(workflow, request.inputs ?? {}, {
        prompt: promptOf(request.prompt, thread),
        threadId: thread.id,
        projectId,
        userId: thread.userId,
        cwd: '.',
      });
      if (inputs.isErr()) return err(refusal(400, `Invalid workflow inputs: ${inputs.error}`));

      const runId = nanoid();
      const started = await driver.start({
        id: runId,
        userId: thread.userId,
        projectId,
        threadId: thread.id,
        workflowName: workflow.name,
        definition: JSON.stringify(bundle),
        digest,
        inputs: JSON.stringify(inputs.value),
        source: 'manual',
        createdAt: now(),
      });
      if (started) return ok({ state: 'started', runId });
      return err(
        (await alreadyWorking(thread.id)) ?? refusal(409, 'Another run just started', WORKING),
      );
    },

    async cancel(run: WorkflowRunRow): Promise<Result<void, RunRefusal>> {
      return (await driver.cancel(run)) ? ok(undefined) : err(refusal(409, 'This run has ended.'));
    },

    /** Make a failed run work again: its finished steps are kept. */
    async resume(run: WorkflowRunRow, thread: RunThread): Promise<Result<void, RunRefusal>> {
      const refused = await startRefusal(thread, run);
      if (refused) return err(refused);
      try {
        if (await driver.resume(run.id)) return ok(undefined);
      } catch (error) {
        // Two starts at once: the index let the other one in.
        const other = await alreadyWorking(run.threadId);
        if (other) return err(other);
        throw error;
      }
      return err(refusal(409, 'Only a failed run can be resumed.'));
    },
  };
}

function compileProblem(opened: OpenedBundle): string | undefined {
  const compiled = compileBundle(opened);
  return compiled.isErr() ? compiled.error : undefined;
}

/** What the run works on: its owner's text, else what the thread was started with. */
function promptOf(sent: string | undefined, thread: RunThread): string {
  return sent?.trim() || thread.initialPrompt?.trim() || thread.title?.trim() || 'Continue.';
}
