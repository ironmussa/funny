/**
 * POST /api/threads/:id/sandbox/checkout (change thread-sandboxes)
 *
 * Called by the server on a thread's sandbox runner right after it connects:
 * clones the thread's project at its canonical path with the owner's
 * per-operation GitHub credential. Owner only (no steer delegation); the path
 * must be exactly the project's path, so the route cannot write elsewhere.
 */

import { normalize } from 'path';

import { badRequest, forbidden, type DomainError } from '@funny/shared/errors';
import type { JsonValue } from '@funny/shared/json';
import { Hono } from 'hono';
import { err, ok, type Result } from 'neverthrow';
import { z } from 'zod';

import { log } from '../lib/logger.js';
import { announceRestoredWork, sandboxBackups } from '../services/sandbox-backup.js';
import { checkoutProjectIntoSandbox } from '../services/sandbox-checkout.js';
import { prepareSandboxGithub } from '../services/sandbox-github-auth.js';
import { isSandboxRunner } from '../services/sandbox-runner.js';
import * as tm from '../services/thread-manager.js';
import type { HonoEnv } from '../types/hono-env.js';
import { resultToResponse } from '../utils/result-response.js';
import { requireProject, requireThread } from '../utils/route-helpers.js';
import { validate } from '../validation/schemas.js';
import { resolveGithubToken } from './github/helpers.js';

const checkoutSchema = z
  .object({
    path: z.string().min(1).max(4096),
    repoUrl: z.string().min(1).max(2048),
    branch: z.string().min(1).max(255).optional(),
    // This sandbox replaces a lost one: put the copy of its work back.
    restoreBackup: z.boolean().optional(),
  })
  .strict();

/** The project the thread works in, both `userId`'s to use. */
async function projectOf(
  threadId: string,
  userId: string,
  organizationId: string | null,
): Promise<Result<{ path: string }, DomainError>> {
  const thread = await requireThread(threadId, userId);
  if (thread.isErr()) return err(thread.error);
  if (!thread.value.projectId) return err(badRequest('Scratch threads have no repository'));
  return requireProject(thread.value.projectId, userId, organizationId);
}

/** {@link projectOf}, when its path is exactly the requested checkout path. */
async function checkoutTarget(
  threadId: string,
  userId: string,
  organizationId: string | null,
  path: string,
): Promise<Result<{ path: string }, DomainError>> {
  const project = await projectOf(threadId, userId, organizationId);
  if (project.isErr()) return err(project.error);
  return normalize(path) === normalize(project.value.path)
    ? ok(project.value)
    : err(forbidden('Checkout path must be the project path'));
}

/**
 * The token to clone with. A sandbox never holds the owner's PAT: it clones
 * with the thread's repository-scoped GitHub App token (sandbox-github-app-tokens).
 */
async function checkoutToken(threadId: string, userId: string): Promise<string | null> {
  if (isSandboxRunner()) return (await prepareSandboxGithub(threadId))?.token ?? null;
  return (await resolveGithubToken(userId))?.token ?? null;
}

/**
 * The remote may not have the requested branch: record the one actually
 * checked out, so the thread shows the branch its sandbox works on.
 */
async function recordCheckedOutBranch(
  threadId: string,
  requested: string | undefined,
  checkedOut: string | null | undefined,
): Promise<void> {
  if (checkedOut && checkedOut !== requested) {
    await tm.updateThread(threadId, { baseBranch: checkedOut });
  }
}

export const sandboxCheckoutRoutes = new Hono<HonoEnv>();

sandboxCheckoutRoutes.post('/:id/sandbox/checkout', async (c) => {
  const userId = c.get('userId');
  const threadId = c.req.param('id');
  const parsed = validate(checkoutSchema, await c.req.json<JsonValue>().catch(() => null));
  if (parsed.isErr()) return resultToResponse(c, parsed);

  const target = await checkoutTarget(threadId, userId, c.get('organizationId'), parsed.value.path);
  if (target.isErr()) return resultToResponse(c, target);

  const token = await checkoutToken(threadId, userId);
  const { restoreBackup, ...checkout } = parsed.value;
  const result = await checkoutProjectIntoSandbox({
    ...checkout,
    token,
    ...(restoreBackup ? { restoreThreadId: threadId } : null),
  });
  if (result.isErr()) {
    log.warn('Sandbox checkout failed', {
      namespace: 'thread-sandboxes',
      threadId,
      error: result.error.message,
    });
    return resultToResponse(c, result);
  }
  if (result.value.restored) {
    await announceRestoredWork(userId, threadId, result.value.restored);
  }
  // A restored checkout is on the work's own branch, not on its base.
  if (!result.value.restored?.found) {
    await recordCheckedOutBranch(threadId, parsed.value.branch, result.value.branch);
  }
  return c.json(result.value);
});

/**
 * POST /api/threads/:id/sandbox/backup: copy the thread's work to its GitHub
 * repository now. Called by the server before it puts the sandbox to sleep.
 * Owner only, on the thread's own checkout.
 */
sandboxCheckoutRoutes.post('/:id/sandbox/backup', async (c) => {
  const userId = c.get('userId');
  const threadId = c.req.param('id');
  const project = await projectOf(threadId, userId, c.get('organizationId'));
  if (project.isErr()) return resultToResponse(c, project);
  const copied = await sandboxBackups.backup({ threadId, userId, cwd: project.value.path });
  return resultToResponse(
    c,
    copied.map(() => ({ ok: true })),
  );
});
