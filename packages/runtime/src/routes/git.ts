/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 * @domain depends: GitService
 */

import { worktreeMissingMessage } from '@funny/shared/worktree-state';
import { Hono, type Context } from 'hono';

import { canDoGitOps, isWorktreeCheckoutMissing } from '../services/thread-context.js';
import * as tm from '../services/thread-manager.js';
import type { HonoEnv } from '../types/hono-env.js';
import { commitRoutes } from './git/commit.js';
import { diffRoutes } from './git/diff.js';
import { followRoutes } from './git/follow.js';
import { invalidateGitStatusCacheByProject } from './git/helpers.js';
import { logRoutes } from './git/log.js';
import { remoteRoutes } from './git/remote.js';
import './git/scan-telemetry.js';
import { stageRoutes } from './git/stage.js';
import { stashRoutes } from './git/stash.js';
import { statusRoutes } from './git/status.js';
import { undoRoutes } from './git/undo.js';
import { workflowRoutes } from './git/workflow.js';

export { invalidateGitStatusCacheByProject };

export const gitRoutes = new Hono<HonoEnv>();

/**
 * Refuse git operations a thread cannot run: a scratch thread has no repo,
 * and a worktree thread whose checkout no longer exists would only get git's
 * "not a git repository" for every request. The message says what is missing,
 * never who removed it: the thread view asks the worktree state for the rest.
 */
async function rejectThreadWithoutGit(c: Context<HonoEnv>, threadId: string) {
  const thread = await tm.getThread(threadId);
  // Unknown thread: let the sub-route answer 404.
  if (!thread) return null;
  if (!canDoGitOps(thread)) {
    return c.json(
      {
        error: 'Git operations are not available for scratch threads',
        code: 'git-not-allowed-for-scratch',
      },
      400,
    );
  }
  if (isWorktreeCheckoutMissing(thread)) {
    return c.json(
      {
        error: worktreeMissingMessage(thread.worktreePath),
        code: 'worktree-missing',
      },
      409,
    );
  }
  return null;
}

// Sub-routes take the thread as `?threadId=` (project routes) or as the
// `:threadId` path segment. When neither is present, fall through; the
// sub-route already validates `projectId`.
gitRoutes.use('*', async (c, next) => {
  const threadId = c.req.query('threadId');
  if (!threadId) return next();
  return (await rejectThreadWithoutGit(c, threadId)) ?? next();
});

gitRoutes.use('/:threadId/*', async (c, next) => {
  const threadId = c.req.param('threadId');
  // `/project/:projectId/*` shares the shape; the `*` guard above covers it.
  if (!threadId || threadId === 'project' || c.req.query('threadId')) return next();
  // The pattern also matches a path of one segment: `/status` (the project's
  // bulk status) names a route, not a thread. Asking the server for a thread
  // called "status" is refused, which failed the whole request.
  if (c.req.path.endsWith(`/${threadId}`)) return next();
  return (await rejectThreadWithoutGit(c, threadId)) ?? next();
});

gitRoutes.route('/', statusRoutes);
gitRoutes.route('/', followRoutes);
gitRoutes.route('/', diffRoutes);
gitRoutes.route('/', logRoutes);
gitRoutes.route('/', stashRoutes);
gitRoutes.route('/', undoRoutes);
gitRoutes.route('/', stageRoutes);
gitRoutes.route('/', commitRoutes);
gitRoutes.route('/', remoteRoutes);
gitRoutes.route('/', workflowRoutes);
