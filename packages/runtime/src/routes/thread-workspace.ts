/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * DELETE /api/threads/:id/scratch (track-funny-actions, design D8): the server
 * asks for it after deleting a scratch thread. The directory is derived from
 * the caller's signed identity (`scratchPathFor(userId, id)`), never from the
 * request, so a caller can only ever remove their own scratch directory. The
 * thread row is usually gone by then; if it still exists it must be the
 * caller's own scratch thread.
 */
import { existsSync } from 'fs';

import { badRequest, notFound } from '@funny/shared/errors';
import { scratchCleanupRequest } from '@funny/shared/worktree-cleanup';
import { Hono } from 'hono';
import { err } from 'neverthrow';

import { containsGitRepo, createScratchCleanup } from '../services/auto-cleanup.js';
import { isScratchThread, scratchPathFor } from '../services/thread-context.js';
import * as tm from '../services/thread-manager.js';
import { removeScratchWorkspace } from '../services/workspace-cleanup.js';
import type { HonoEnv } from '../types/hono-env.js';
import { recordedFailureResponse, resultToResponse } from '../utils/result-response.js';

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export const threadWorkspaceRoutes = new Hono<HonoEnv>();

threadWorkspaceRoutes.delete('/:id/scratch', async (c) => {
  const id = c.req.param('id');
  const userId = c.get('userId');
  if (!ID_RE.test(id) || !userId || !ID_RE.test(userId)) {
    return resultToResponse(c, err(badRequest('Invalid thread id')));
  }

  const thread = await tm.getThread(id);
  // Another user's thread answers as if it did not exist.
  if (thread && thread.userId !== userId) return resultToResponse(c, err(notFound('Not found')));
  if (thread && !isScratchThread(thread)) {
    return resultToResponse(c, err(badRequest('Not a scratch thread')));
  }

  const removed = await removeScratchWorkspace({
    userId,
    threadId: id,
    scratchPath: scratchPathFor(userId, id),
  });
  if (removed.isErr()) return recordedFailureResponse(c, removed.error);
  return c.json({ ok: true });
});

const runScratchCleanup = createScratchCleanup({
  getThread: async (id) => tm.getThread(id),
  isScratchThread,
  scratchPathFor,
  pathExists: existsSync,
  containsGitRepo: (path) => containsGitRepo(path),
  removeScratchWorkspace,
});

// POST /api/threads/scratch-cleanup (openspec `storage-cleanup`): the storage
// cleanup's scratch candidates, planned by the server from its rows. Each
// folder comes from the caller's signed identity; one holding a Git
// repository is kept. Scratch files are not in Git: a removal is final.
threadWorkspaceRoutes.post('/scratch-cleanup', async (c) => {
  const userId = c.get('userId');
  if (!userId || !ID_RE.test(userId)) return resultToResponse(c, err(badRequest('Invalid user')));
  const parsed = scratchCleanupRequest.safeParse(await c.req.json());
  if (!parsed.success) return resultToResponse(c, err(badRequest(parsed.error.message)));
  const candidates = parsed.data.candidates.filter((candidate) => ID_RE.test(candidate.threadId));
  return c.json(await runScratchCleanup({ userId, candidates }));
});
