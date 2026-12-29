/**
 * What a workflow run of the server needs from the runner of its thread
 * (openspec durable-workflow-runs, D3 and D5):
 *
 * POST   /api/threads/:id/workflow-bundle     — the definition in the thread's checkout
 * POST   /api/threads/:id/workflow-steps      — start a step, or read the one of the same key
 * GET    /api/threads/:id/workflow-steps/:key — poll it
 * DELETE /api/threads/:id/workflow-steps/:key — stop it
 *
 * Owner only (no steer delegation). A worktree thread without its worktree
 * never falls back to the project's checkout.
 */

import { WORKFLOW_STEP_UNKNOWN, workflowStepStart } from '@funny/shared/contracts/workflow-steps';
import { buildWorkflowBundle, loadWorkflowCatalog } from '@funny/workflows';
import { Hono, type Context } from 'hono';
import { ok } from 'neverthrow';
import { z } from 'zod';

import { resolveBuiltinAgentByName } from '../services/agent-registry.js';
import {
  canDoGitOps,
  hasNoWorktreeRecorded,
  isWorktreeCheckoutMissing,
  runsInSandbox,
} from '../services/thread-context.js';
import {
  firstWorktreeBranch,
  startInFirstWorktree,
} from '../services/thread-service/first-worktree.js';
import {
  getWorkflowStep,
  startWorkflowStep,
  stopWorkflowStep,
} from '../services/workflow-steps.js';
import type { HonoEnv } from '../types/hono-env.js';
import {
  answerRefusal,
  type OwnedThread,
  projectPathOf,
  refuse,
  withOwnedThread,
  withProjectAndBody,
} from './owned-thread.js';

export const workflowRunRoutes = new Hono<HonoEnv>();

const bundleRequest = z.object({ name: z.string().min(1) });

/** The path of the project of a thread a workflow may work on, or why it may not. */
async function workflowProject(c: Context<HonoEnv>, thread: OwnedThread) {
  if (!canDoGitOps(thread) || runsInSandbox(thread)) {
    return refuse(400, 'workflow-not-allowed', 'Workflows run on threads with a local checkout');
  }
  return projectPathOf(thread, c.get('userId'), c.get('organizationId'));
}

workflowRunRoutes.post('/:id/workflow-bundle', (c) =>
  withOwnedThread(c, (thread) =>
    withProjectAndBody(c, workflowProject(c, thread), bundleRequest, async (projectPath, body) => {
      const branch = firstWorktreeBranch(thread);
      if (branch) {
        // Its files are the ones the worktree will have: make it first.
        await startInFirstWorktree(
          { thread, branch, projectPath },
          async () => ok(undefined),
          'idle',
        );
      }
      if (branch || thread.status === 'setting_up') return c.json({ state: 'preparing' }, 202);
      const checkout = checkoutOf(thread, projectPath);
      if ('status' in checkout) return answerRefusal(c, checkout);

      const { workflows } = await loadWorkflowCatalog({ repoRoot: checkout.path });
      const entry = workflows.get(body.name);
      if (!entry) return answerRefusal(c, refuse(400, 'workflow-not-found', 'Workflow not found'));
      const built = buildWorkflowBundle(workflows, body.name, resolveBuiltinAgentByName);
      if (!built.ok) return answerRefusal(c, refuse(400, 'workflow-not-valid', built.error));
      return c.json({ state: 'ready', bundle: built.bundle, filePath: entry.filePath });
    }),
  ),
);

function checkoutOf(thread: OwnedThread, projectPath: string) {
  // Never the project directory for a worktree thread: see `hasNoWorktreeRecorded`.
  if (hasNoWorktreeRecorded(thread) || isWorktreeCheckoutMissing(thread)) {
    return refuse(409, 'worktree-missing', 'The worktree of this thread is missing');
  }
  return { path: thread.worktreePath ?? projectPath };
}

workflowRunRoutes.post('/:id/workflow-steps', (c) =>
  withOwnedThread(c, (thread) =>
    withProjectAndBody(c, workflowProject(c, thread), workflowStepStart, (projectPath, body) => {
      const checkout = checkoutOf(thread, projectPath);
      if ('status' in checkout) return answerRefusal(c, checkout);
      return c.json(
        startWorkflowStep(
          {
            id: thread.id,
            projectId: thread.projectId,
            userId: thread.userId,
            cwd: checkout.path,
          },
          body.key,
          body.action,
        ),
      );
    }),
  ),
);

const unknownStep = (c: Context<HonoEnv>) =>
  c.json({ error: 'Workflow step not found', code: WORKFLOW_STEP_UNKNOWN }, 404);

workflowRunRoutes.get('/:id/workflow-steps/:key', (c) =>
  withOwnedThread(c, (thread) => {
    const step = getWorkflowStep(thread.id, c.req.param('key') ?? '');
    return step ? c.json(step) : unknownStep(c);
  }),
);

workflowRunRoutes.delete('/:id/workflow-steps/:key', (c) =>
  withOwnedThread(c, (thread) =>
    stopWorkflowStep(thread.id, c.req.param('key') ?? '')
      ? c.json({ state: 'stopping' })
      : unknownStep(c),
  ),
);
