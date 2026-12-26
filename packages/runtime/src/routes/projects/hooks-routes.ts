import type { JsonValue } from '@funny/shared/json';
import { type Context, Hono } from 'hono';
import { z } from 'zod';

import { hookFileToReview } from '../../services/commit-hooks.js';
import * as ph from '../../services/project-hooks-service.js';
import type { HonoEnv } from '../../types/hono-env.js';
import { resultToResponse } from '../../utils/result-response.js';
import { requireProject } from '../../utils/route-helpers.js';
import { parseQuery } from '../../validation/request.js';
import {
  acceptHooksSchema,
  createHookSchema,
  hookTypeSchema,
  reorderHooksSchema,
  updateHookSchema,
  validate,
} from '../../validation/schemas.js';

export const projectHooksRoutes = new Hono<HonoEnv>();

const requestedProject = (c: Context<HonoEnv, '/:id/hooks'>) =>
  requireProject(c.req.param('id'), c.get('userId'), c.get('organizationId') ?? undefined);

// GET /api/projects/:id/hooks
projectHooksRoutes.get('/:id/hooks', async (c) => {
  const projectResult = await requestedProject(c);
  if (projectResult.isErr()) return resultToResponse(c, projectResult);

  const query = parseQuery(c, z.object({ hookType: hookTypeSchema.optional() }));
  if (query.isErr()) return resultToResponse(c, query);
  const { path } = projectResult.value;
  const review = await hookFileToReview(path);
  const hooks = ph
    .listHooks(path, query.value.hookType)
    .map((hook) => (review && hook.hookType === 'pre-commit' ? { ...hook, review } : hook));
  return c.json(hooks);
});

// POST /api/projects/:id/hooks/accept — run the project's pre-commit file as it was shown
projectHooksRoutes.post('/:id/hooks/accept', async (c) => {
  const projectResult = await requestedProject(c);
  if (projectResult.isErr()) return resultToResponse(c, projectResult);

  const parsed = validate(acceptHooksSchema, await c.req.json<JsonValue>());
  if (parsed.isErr()) return resultToResponse(c, parsed);
  const accepted = ph.acceptShownHookFile(
    projectResult.value.path,
    'pre-commit',
    parsed.value.review,
  );
  if (!accepted) return c.json({ error: 'The hook file changed since it was shown' }, 409);
  return c.json({ ok: true });
});

// POST /api/projects/:id/hooks — add a command
projectHooksRoutes.post('/:id/hooks', async (c) => {
  const projectResult = await requestedProject(c);
  if (projectResult.isErr()) return resultToResponse(c, projectResult);

  const raw = await c.req.json<JsonValue>();
  const parsed = validate(createHookSchema, raw);
  if (parsed.isErr()) return resultToResponse(c, parsed);

  const { hookType, label, command } = parsed.value;
  const entry = ph.addCommand(projectResult.value.path, hookType, label, command);
  return c.json(entry, 201);
});

// PUT /api/projects/:id/hooks/reorder
projectHooksRoutes.put('/:id/hooks/reorder', async (c) => {
  const projectResult = await requestedProject(c);
  if (projectResult.isErr()) return resultToResponse(c, projectResult);

  const raw = await c.req.json<JsonValue>();
  const parsed = validate(reorderHooksSchema, raw);
  if (parsed.isErr()) return resultToResponse(c, parsed);

  ph.reorderCommands(projectResult.value.path, parsed.value.hookType, parsed.value.newOrder);
  return c.json({ ok: true });
});

// PUT /api/projects/:id/hooks/:hookType/:index — update a command
projectHooksRoutes.put('/:id/hooks/:hookType/:index', async (c) => {
  const projectResult = await requestedProject(c);
  if (projectResult.isErr()) return resultToResponse(c, projectResult);

  // SAFETY: not checked against HookType: the name is one path segment, read
  // as `.husky/<name>`. A name with no hook file has no commands, so the index
  // check in project-hooks-service throws and the route answers 404.
  const hookType = c.req.param('hookType') as import('@funny/shared').HookType;
  const index = parseInt(c.req.param('index'), 10);

  const raw = await c.req.json<JsonValue>();
  const parsed = validate(updateHookSchema, raw);
  if (parsed.isErr()) return resultToResponse(c, parsed);

  try {
    ph.updateCommand(projectResult.value.path, hookType, index, parsed.value);
    return c.json({ ok: true });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : 'Update failed';
    return c.json({ error: message }, 404);
  }
});

// DELETE /api/projects/:id/hooks/:hookType/:index — delete a command
projectHooksRoutes.delete('/:id/hooks/:hookType/:index', async (c) => {
  const projectResult = await requestedProject(c);
  if (projectResult.isErr()) return resultToResponse(c, projectResult);

  // SAFETY: not checked against HookType: the name is one path segment, read
  // as `.husky/<name>`. A name with no hook file has no commands, so the index
  // check in project-hooks-service throws and the route answers 404.
  const hookType = c.req.param('hookType') as import('@funny/shared').HookType;
  const index = parseInt(c.req.param('index'), 10);

  try {
    ph.deleteCommand(projectResult.value.path, hookType, index);
    return c.json({ ok: true });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : 'Delete failed';
    return c.json({ error: message }, 404);
  }
});
