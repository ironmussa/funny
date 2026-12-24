/**
 * The checks of a project's automations on this runner (openspec
 * repo-automations, D3).
 *
 * POST   /api/projects/:id/automation-checks          start one, answers `{ jobId }`
 * GET    /api/projects/:id/automation-checks/:jobId   where it stands
 * DELETE /api/projects/:id/automation-checks/:jobId   stop it
 */

import { automationCheck } from '@funny/shared/contracts/automations';
import { notFound } from '@funny/shared/errors';
import { type Context, Hono } from 'hono';
import { err } from 'neverthrow';

import { cancelCheckJob, readCheckJob, startCheckJob } from '../../services/automation-checks.js';
import { resolveIdentity } from '../../services/git-service.js';
import type { HonoEnv } from '../../types/hono-env.js';
import { resultToResponse } from '../../utils/result-response.js';
import { requireProject } from '../../utils/route-helpers.js';
import { validate } from '../../validation/schemas.js';

export const projectAutomationCheckRoutes = new Hono<HonoEnv>();

const requestProject = (c: Context<HonoEnv>) =>
  requireProject(c.req.param('id') ?? '', c.get('userId'), c.get('organizationId') ?? undefined);

const noSuchCheck = () => err(notFound('Check not found'));

projectAutomationCheckRoutes.post('/:id/automation-checks', async (c) => {
  const project = await requestProject(c);
  if (project.isErr()) return resultToResponse(c, project);
  const check = validate(automationCheck, await c.req.json().catch(() => ({})));
  if (check.isErr()) return resultToResponse(c, check);

  const userId = c.get('userId');
  const { id: projectId, path: projectPath } = project.value;
  const identity = await resolveIdentity(userId, projectId);
  const jobId = startCheckJob({ projectId, userId }, { projectPath, check: check.value, identity });
  return c.json({ jobId }, 202);
});

projectAutomationCheckRoutes.get('/:id/automation-checks/:jobId', async (c) => {
  const project = await requestProject(c);
  if (project.isErr()) return resultToResponse(c, project);
  const owner = { projectId: project.value.id, userId: c.get('userId') };
  const job = readCheckJob(owner, c.req.param('jobId'));
  return job ? c.json(job) : resultToResponse(c, noSuchCheck());
});

projectAutomationCheckRoutes.delete('/:id/automation-checks/:jobId', async (c) => {
  const project = await requestProject(c);
  if (project.isErr()) return resultToResponse(c, project);
  const owner = { projectId: project.value.id, userId: c.get('userId') };
  return cancelCheckJob(owner, c.req.param('jobId'))
    ? c.json({ ok: true })
    : resultToResponse(c, noSuchCheck());
});
