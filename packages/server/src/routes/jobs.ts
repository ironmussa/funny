/**
 * Agent-job routes for the central server.
 *
 * Jobs (funny-owned detached background processes) are persisted in the server
 * DB; the web client lists them over the `jobs` tRPC procedure
 * (trpc/ports/background.ts), so the bare `GET /api/jobs` is not answered here
 * (app.ts refuses it). Reading the log, cancelling and releasing must reach the
 * runner that owns the process, taken from the job's stored row: the runner that
 * launched it, or the sandbox runner of a sandbox thread. The runner still
 * validates job ownership.
 */

import { Hono, type Context } from 'hono';

import { repos } from '../db/repos.js';
import type { ServerEnv } from '../lib/types.js';
import { createProxyToRunner, type ProxyTransport } from '../middleware/proxy.js';
import { isSandboxThread, runnerOfWork } from '../services/data-scope.js';

export function createJobRoutes(transport: ProxyTransport = {}) {
  const routes = new Hono<ServerEnv>();

  /** Proxies a request about one of the caller's jobs to the runner it runs on. */
  const proxyJob = async (c: Context<ServerEnv, '/:id/*'>, overrides: ProxyTransport = {}) => {
    const job = await repos.jobs().getById(c.req.param('id'));
    if (!job || job.userId !== c.get('userId')) return c.json({ error: 'Not found' }, 404);
    const { threadId } = job;
    const thread = await repos.threads().getThread(threadId);
    const runnerId = await runnerOfWork(job);
    const runner =
      thread && runnerId && !(await isSandboxThread(threadId))
        ? { runnerId, projectId: thread.projectId || null }
        : undefined;
    return createProxyToRunner({ ...transport, ...overrides, threadId, runner })(c);
  };

  // The thread polls the log of a running job: a read never wakes a stopped
  // sandbox, or it would keep it from ever stopping.
  routes.get('/:id/log', (c) => proxyJob(c, { sandboxWaker: null }));
  routes.post('/:id/cancel', (c) => proxyJob(c));
  routes.post('/:id/release', (c) => proxyJob(c));
  return routes;
}

export const jobRoutes = createJobRoutes();
