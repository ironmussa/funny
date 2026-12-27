/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 */

import { Hono } from 'hono';

import { closeCheckout, openCheckout } from '../../services/open-checkout-leases.js';
import type { HonoEnv } from '../../types/hono-env.js';
import { resultToResponse } from '../../utils/result-response.js';
import { requireThread } from '../../utils/route-helpers.js';
import { readBody } from '../../validation/request.js';
import { followCheckoutSchema } from '../../validation/schemas.js';
import { requireProjectCwd } from './helpers.js';

export const followRoutes = new Hono<HonoEnv>();

// POST /api/git/:threadId/follow — a conversation on screen starts, renews or
// ends (`open: false`) its lease on the thread's checkout, so the runner
// reports the changes made to it with no agent running. Owner only: a steer
// sharee has the client's poll.
followRoutes.post('/:threadId/follow', async (c) => {
  const threadId = c.req.param('threadId');
  const userId = c.get('userId');
  const body = await readBody(c, followCheckoutSchema);
  if (body.isErr()) return resultToResponse(c, body);
  const thread = await requireThread(threadId, userId);
  if (thread.isErr()) return resultToResponse(c, thread);

  const { viewerId, open } = body.value;
  if (!open) {
    closeCheckout(threadId, viewerId);
    return c.json({ followed: false, files: false });
  }
  const { projectId, worktreePath } = thread.value;
  const root = await requireProjectCwd(projectId, userId, c.get('organizationId'));
  if (root.isErr()) return resultToResponse(c, root);
  return c.json(
    await openCheckout(
      { projectId, projectPath: root.value, threadId, userId, worktreePath: worktreePath ?? null },
      viewerId,
    ),
  );
});
