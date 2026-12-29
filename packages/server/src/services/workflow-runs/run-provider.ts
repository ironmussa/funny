/**
 * @domain subdomain: Workflow Runs
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: application
 *
 * The actions of a workflow run on the server (openspec durable-workflow-runs,
 * D5): agent steps are threads, commands and Git are steps on the owner's
 * runner, approvals are stored questions, and the rest are writes of the server that are harmless to repeat.
 */
import type { ApiPorts } from '@funny/api';
import { THREAD_STAGE_VALUES, THREAD_STATUS_VALUES } from '@funny/shared/contracts/threads';
import type { WorkflowStepAction } from '@funny/shared/contracts/workflow-steps';
import type { ActionExecution, ActionProvider, ActionResult } from '@funny/workflows/compiler';

import { repos } from '../../db/repos.js';
import { log } from '../../lib/logger.js';
import { toThread } from '../../lib/thread-response.js';
import { runAgentStep } from './agent-step.js';
import { runApprovalStep } from './approval-step.js';
import { runRunnerStep } from './runner-step.js';
import type { StepHost } from './step-host.js';

/** Writes a thread's status and stage, as the kanban does. */
export type ThreadLifecycle = Pick<ApiPorts['threads'], 'setStatus' | 'setStage'>;

const unsupported = (action: string) => async (): Promise<ActionResult> => ({
  ok: false,
  error: `${action} runs only in the issue factory`,
});

const refuse = (error: string): ActionResult => ({ ok: false, error });

export function createRunProvider(host: StepHost, lifecycle: ThreadLifecycle): ActionProvider {
  const { run } = host;
  const step = (execution: ActionExecution | undefined, action: WorkflowStepAction) =>
    runRunnerStep(host, execution, action);

  return {
    spawnAgent: (opts) => runAgentStep(host, opts),
    runCommand: ({ command, cwd, timeout, execution }) =>
      step(execution, { kind: 'command', command, cwd, timeoutMs: timeout }),
    gitCommit: ({ message, files, amend, noVerify, execution }) =>
      step(execution, { kind: 'commit', message, files, amend, noVerify }),
    gitPush: ({ execution }) => step(execution, { kind: 'push' }),
    createPr: ({ title, body, base, draft, execution }) =>
      step(execution, { kind: 'pull-request', title, body, base, draft }),

    // The message is the step's stored output: the run shows it.
    async notify({ message, level }) {
      log.info('Workflow run message', {
        namespace: 'workflow-runs',
        runId: run.id,
        level: level ?? 'info',
        length: message.length,
      });
      return { ok: true, output: message };
    },

    async setStatus({ value, reason }) {
      const status = THREAD_STATUS_VALUES.find((known) => known === value);
      if (!status) return refuse(`Unknown thread status "${value}"`);
      const written = await lifecycle.setStatus(run.userId, run.threadId, status, reason);
      return written.isOk() ? { ok: true, output: value } : refuse(written.error.message);
    },

    async setStage({ value, reason }) {
      const stage = THREAD_STAGE_VALUES.find((known) => known === value);
      if (!stage) return refuse(`Unknown thread stage "${value}"`);
      const thread = await repos.threads().getThread(run.threadId);
      if (!thread) return refuse('The thread of this run no longer exists');
      const moved = await lifecycle.setStage(run.userId, toThread(thread), stage, reason);
      return moved.isOk() ? { ok: true, output: value } : refuse(moved.error.message);
    },

    waitCi: unsupported('wait_ci'),
    merge: unsupported('merge'),
    requestApproval: (opts) => runApprovalStep(host, opts),
  };
}
