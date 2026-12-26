/**
 * The check of an automation's run, in the workspace of the run's thread
 * (openspec automation-workspace, D3).
 *
 * POST   /api/threads/:id/automation-checks          start one, answers `{ jobId }`
 * GET    /api/threads/:id/automation-checks/:jobId   where it stands
 * DELETE /api/threads/:id/automation-checks/:jobId   stop it
 *
 * Owner only (no steer delegation), and only a read-only thread with a checkout
 * of its own: a worktree, or on a sandbox's runner the one of its sandbox. Never
 * the project's own directory on the member's machine.
 */

import { automationCheck } from '@funny/shared/contracts/automations';
import { Hono } from 'hono';

import { type CheckOwner, runThreadCheck, startCheckJob } from '../services/automation-checks.js';
import { isSandboxRunner } from '../services/sandbox-runner.js';
import {
  isReadOnlyThread,
  isWorktreeCheckoutMissing,
  runsInSandbox,
} from '../services/thread-context.js';
import type { HonoEnv } from '../types/hono-env.js';
import { answerCheck, answerCheckStop } from './check-answers.js';
import {
  answerRefusal,
  type OwnedThread,
  projectPathOf,
  refuse,
  withOwnedThread,
  withProjectAndBody,
} from './owned-thread.js';

export const threadAutomationCheckRoutes = new Hono<HonoEnv>();

const ownerOf = (thread: OwnedThread): CheckOwner => ({
  scope: `thread:${thread.id}`,
  userId: thread.userId,
});

threadAutomationCheckRoutes.post('/:id/automation-checks', (c) =>
  withOwnedThread(c, (thread) => {
    if (!isReadOnlyThread(thread)) {
      return answerRefusal(c, refuse(400, 'not-read-only', 'A check needs a read-only thread'));
    }
    const inSandbox = runsInSandbox(thread);
    if (
      inSandbox ? !isSandboxRunner() : !thread.worktreePath || isWorktreeCheckoutMissing(thread)
    ) {
      return answerRefusal(c, refuse(409, 'worktree-missing', 'The thread has no checkout'));
    }
    const project = projectPathOf(thread, c.get('userId'), c.get('organizationId'));
    return withProjectAndBody(c, project, automationCheck, (projectPath, check) => {
      const path = inSandbox ? projectPath : (thread.worktreePath ?? projectPath);
      const workspace = { path, branch: thread.baseBranch ?? 'the default branch' };
      const jobId = startCheckJob(ownerOf(thread), (signal) =>
        runThreadCheck({ projectPath, check, workspace }, signal),
      );
      return c.json({ jobId }, 202);
    });
  }),
);

threadAutomationCheckRoutes.get('/:id/automation-checks/:jobId', (c) =>
  withOwnedThread(c, (thread) => answerCheck(c, ownerOf(thread))),
);

threadAutomationCheckRoutes.delete('/:id/automation-checks/:jobId', (c) =>
  withOwnedThread(c, (thread) => answerCheckStop(c, ownerOf(thread))),
);
