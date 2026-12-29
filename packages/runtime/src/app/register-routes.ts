import type { Hono } from 'hono';

import { mutationRateLimit } from '../middleware/rate-limit.js';
import browseRoutes from '../routes/browse.js';
import { browserSessionRoutes } from '../routes/browser-session.js';
import { designProjectRoutes } from '../routes/designs.js';
import { desktopRoutes } from '../routes/desktop.js';
import { deviceRoutes } from '../routes/device.js';
import { factoryFlowSetupRoutes } from '../routes/factory-flow-setup.js';
import { factoryStepRoutes } from '../routes/factory-steps.js';
import filesRoutes from '../routes/files.js';
import { gitRoutes } from '../routes/git.js';
import { githubRoutes } from '../routes/github.js';
import { jobRoutes } from '../routes/jobs.js';
import mcpRoutes from '../routes/mcp.js';
import { pipelineRuntimeRoutes } from '../routes/pipelines.js';
import pluginRoutes from '../routes/plugins.js';
import { projectRoutes } from '../routes/projects.js';
import { regressionProofRoutes } from '../routes/regression-proof.js';
import { sandboxCheckoutRoutes } from '../routes/sandbox-checkout.js';
import skillsRoutes from '../routes/skills.js';
import { testRoutes } from '../routes/tests.js';
import { textSearchRoutes } from '../routes/text-search.js';
import { threadAutomationCheckRoutes } from '../routes/thread-automation-checks.js';
import { threadRoutes } from '../routes/threads.js';
import { uploadRoutes } from '../routes/uploads.js';
import { workflowRunRoutes } from '../routes/workflow-runs.js';
import { workflowRuntimeRoutes } from '../routes/workflows.js';
import { worktreeRoutes } from '../routes/worktrees.js';
import type { HonoEnv } from '../types/hono-env.js';

/**
 * Mounts every domain route module on the given Hono app and applies the
 * stricter mutation rate limit to mutation-heavy paths. Pulled out of app.ts
 * so the bootstrap file doesn't import all 14 route modules directly.
 */
export function registerRoutes(app: Hono<HonoEnv>): void {
  // Tiered rate limits: stricter limits for mutation-heavy endpoints
  app.use('/api/threads/*', mutationRateLimit());
  app.use('/api/git/*', mutationRateLimit());
  app.use('/api/worktrees/*', mutationRateLimit());
  app.use('/api/uploads/*', mutationRateLimit());

  app.route('/api/projects', projectRoutes);
  app.route('/api/threads', sandboxCheckoutRoutes);
  app.route('/api/threads', regressionProofRoutes);
  app.route('/api/threads', factoryFlowSetupRoutes);
  app.route('/api/threads', factoryStepRoutes);
  app.route('/api/threads', workflowRunRoutes);
  app.route('/api/threads', threadAutomationCheckRoutes);
  app.route('/api/threads', threadRoutes);
  app.route('/api/uploads', uploadRoutes);
  app.route('/api/git', gitRoutes);
  app.route('/api/browse', browseRoutes);
  app.route('/api/files', filesRoutes);
  app.route('/api/mcp', mcpRoutes);
  app.route('/api/skills', skillsRoutes);
  app.route('/api/plugins', pluginRoutes);
  app.route('/api/worktrees', worktreeRoutes);
  app.route('/api/github', githubRoutes);
  app.route('/api/tests', testRoutes);
  app.route('/api/jobs', jobRoutes);
  app.route('/api/pipelines', pipelineRuntimeRoutes);
  app.route('/api/workflows', workflowRuntimeRoutes);
  app.route('/api/projects', designProjectRoutes);
  app.route('/api/browser-session', browserSessionRoutes);
  app.route('/api/desktop', desktopRoutes);
  app.route('/api/device', deviceRoutes);
  app.route('/api/search', textSearchRoutes);
}
