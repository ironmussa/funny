/**
 * Agent-job routes for the central server.
 *
 * Jobs (funny-owned detached background processes) are persisted in the server
 * DB; the web client lists them over the `jobs` tRPC procedure
 * (trpc/ports/background.ts), so the bare `GET /api/jobs` is not answered here
 * (app.ts refuses it). Reading the log, cancelling and releasing must reach the
 * runner that owns the process: the one its thread runs on, taken from the
 * job's stored row (a sandbox thread's job is its sandbox runner's only). The
 * runner still validates job ownership.
 */

import { Hono, type Context } from 'hono';

import { repos } from '../db/repos.js';
import type { ServerEnv } from '../lib/types.js';
import { createProxyToRunner, type ProxyTransport } from '../middleware/proxy.js';

export function createJobRoutes(transport: ProxyTransport = {}) {
  const routes = new Hono<ServerEnv>();

  /** Proxies a request about one of the caller's jobs to the runner of its thread. */
  const proxyJob = async (c: Context<ServerEnv, '/:id/*'>, overrides: ProxyTransport = {}) => {
    const job = await repos.jobs().getById(c.req.param('id'));
    if (!job || job.userId !== c.get('userId')) return c.json({ error: 'Not found' }, 404);
    return createProxyToRunner({ ...transport, ...overrides, threadId: job.threadId })(c);
  };

  // The thread polls the log of a running job: a read never wakes a stopped
  // sandbox, or it would keep it from ever stopping.
  routes.get('/:id/log', (c) => proxyJob(c, { sandboxWaker: null }));
  routes.post('/:id/cancel', (c) => proxyJob(c));
  routes.post('/:id/release', (c) => proxyJob(c));
  return routes;
}

export const jobRoutes = createJobRoutes();
