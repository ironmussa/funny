/**
 * The trial of an automation's check on this runner (openspec
 * repo-automations, D3), in a temporary worktree. A run's check is in
 * `routes/thread-automation-checks.ts`.
 *
 * POST   /api/projects/:id/automation-checks          start one, answers `{ jobId }`
 * GET    /api/projects/:id/automation-checks/:jobId   where it stands
 * DELETE /api/projects/:id/automation-checks/:jobId   stop it
 */

import { automationCheck } from '@funny/shared/contracts/automations';
import type { JsonValue } from '@funny/shared/json';
import { type Context, Hono } from 'hono';

import { type CheckOwner, runCheck, startCheckJob } from '../../services/automation-checks.js';
import { resolveIdentity } from '../../services/git-service.js';
import type { HonoEnv } from '../../types/hono-env.js';
import { resultToResponse } from '../../utils/result-response.js';
import { requireProject } from '../../utils/route-helpers.js';
import { validate } from '../../validation/schemas.js';
import { answerCheck, answerCheckStop } from '../check-answers.js';

export const projectAutomationCheckRoutes = new Hono<HonoEnv>();

const requestProject = (c: Context<HonoEnv>) =>
  requireProject(c.req.param('id') ?? '', c.get('userId'), c.get('organizationId') ?? undefined);

const ownerOf = (c: Context<HonoEnv>, projectId: string): CheckOwner => ({
  scope: `project:${projectId}`,
  userId: c.get('userId'),
});

projectAutomationCheckRoutes.post('/:id/automation-checks', async (c) => {
  const project = await requestProject(c);
  if (project.isErr()) return resultToResponse(c, project);
  const check = validate(automationCheck, await c.req.json<JsonValue>().catch(() => ({})));
  if (check.isErr()) return resultToResponse(c, check);

  const { id: projectId, path: projectPath } = project.value;
  const identity = await resolveIdentity(c.get('userId'), projectId);
  const jobId = startCheckJob(ownerOf(c, projectId), (signal) =>
    runCheck({ projectPath, check: check.value, identity }, signal),
  );
  return c.json({ jobId }, 202);
});

projectAutomationCheckRoutes.get('/:id/automation-checks/:jobId', async (c) => {
  const project = await requestProject(c);
  if (project.isErr()) return resultToResponse(c, project);
  return answerCheck(c, ownerOf(c, project.value.id));
});

projectAutomationCheckRoutes.delete('/:id/automation-checks/:jobId', async (c) => {
  const project = await requestProject(c);
  if (project.isErr()) return resultToResponse(c, project);
  return answerCheckStop(c, ownerOf(c, project.value.id));
});
