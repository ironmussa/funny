import { optionalField, requiredText } from '@funny/shared/validation/body-helpers';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';

import {
  discoverTestFiles,
  discoverTestsInFile,
  runTest,
  stopTest,
} from '../services/test-runner.js';
import type { HonoEnv } from '../types/hono-env.js';
import { resultToResponse } from '../utils/result-response.js';
import { parseJsonBody } from '../validation/request.js';
import { requireAccessibleProject } from './github/helpers.js';

export const testRoutes = new Hono<HonoEnv>();

const runTestBody = z.object({
  file: requiredText('Missing file parameter'),
  line: optionalField(z.number()),
  projects: optionalField(z.array(z.string())),
});

// GET /api/tests/:projectId/files — discover test files
testRoutes.get('/:projectId/files', async (c) => {
  const projectId = c.req.param('projectId');
  const userId = c.get('userId');

  const project = await requireAccessibleProject(projectId, userId, c.get('organizationId'));
  if (!project) {
    return c.json({ error: 'Project not found' }, 404);
  }

  const files = await discoverTestFiles(project.path);
  return c.json(files.map((path) => ({ path })));
});

// GET /api/tests/:projectId/specs — discover individual tests in a file
testRoutes.get('/:projectId/specs', async (c) => {
  const projectId = c.req.param('projectId');
  const userId = c.get('userId');
  const file = c.req.query('file');

  if (!file) {
    return c.json({ error: 'Missing file query param' }, 400);
  }

  const project = await requireAccessibleProject(projectId, userId, c.get('organizationId'));
  if (!project) {
    return c.json({ error: 'Project not found' }, 404);
  }

  const result = await discoverTestsInFile(project.path, file);
  if ('error' in result) {
    // SAFETY: discoverTestsInFile fails only with 400 (invalid file) or 500
    // (Playwright failed or printed unparsable output).
    return c.json({ error: result.error }, result.status as ContentfulStatusCode);
  }
  return c.json({ file, specs: result.specs, suites: result.suites, projects: result.projects });
});

// POST /api/tests/:projectId/run — run a test file (or a single test at a line)
testRoutes.post('/:projectId/run', async (c) => {
  const projectId = c.req.param('projectId');
  const userId = c.get('userId');

  const project = await requireAccessibleProject(projectId, userId, c.get('organizationId'));
  if (!project) {
    return c.json({ error: 'Project not found' }, 404);
  }

  const parsed = await parseJsonBody(c, runTestBody);
  if (parsed.isErr()) return resultToResponse(c, parsed);
  const body = parsed.value;

  const result = await runTest(
    projectId,
    project.path,
    body.file,
    userId,
    body.line,
    body.projects,
  );

  if ('error' in result) {
    // SAFETY: runTest fails only with 409 (a test is already running) or 400
    // (invalid file).
    return c.json({ error: result.error }, result.status as ContentfulStatusCode);
  }

  return c.json({ runId: result.runId });
});

// POST /api/tests/:projectId/stop — stop a running test
testRoutes.post('/:projectId/stop', async (c) => {
  const projectId = c.req.param('projectId');
  const userId = c.get('userId');

  const project = await requireAccessibleProject(projectId, userId, c.get('organizationId'));
  if (!project) {
    return c.json({ error: 'Project not found' }, 404);
  }

  await stopTest(projectId, userId);
  return c.json({ ok: true });
});
