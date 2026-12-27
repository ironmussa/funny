/**
 * @domain subdomain: Shared Kernel
 * @domain type: bounded-context
 * @domain layer: infrastructure
 *
 * Standalone runtime entry point — stateless runner mode.
 *
 * The runtime is stateless: it has no database and no auth of its own.
 * It connects to a central server via TEAM_SERVER_URL to receive work
 * and proxy data persistence over WebSocket.
 *
 * Required env vars:
 *   TEAM_SERVER_URL    — URL of the central server (e.g. https://funny.example.com)
 *   RUNNER_AUTH_SECRET  — Shared secret for runner ↔ server authentication
 */

import 'zod/compile';

// On Windows, bun --watch forks worker processes — each has its own globalThis.
// Ghost sockets from previous workers can block the port.
if (process.platform === 'win32') {
  await import('./kill-port.js');
}

import { existsSync } from 'fs';
import { join, resolve } from 'path';

import { standaloneAssetPath } from '@funny/shared/lib/standalone-assets';
import { serveStatic } from '@hono/bun';
import { Hono } from 'hono';

import { initRuntime } from './app/init-runtime.js';
import { registerRoutes } from './app/register-routes.js';
import { setupMiddleware } from './app/setup-middleware.js';
import { registerSystemRoutes } from './app/system-routes.js';
import { BUILD_INFO } from './lib/build-info.js';
import { refuseHostRunnerPort, runnerPort } from './lib/host-runner-port.js';
import { log } from './lib/logger.js';
import { installHeapDiagnostics } from './services/heap-diagnostics.js';
import { shutdownManager, ShutdownPhase } from './services/shutdown-manager.js';
import type { HonoEnv } from './types/hono-env.js';

// Strip CLAUDECODE early so the Agent SDK never detects a "nested session",
// even if the runner was started from inside a Claude Code terminal.
// Use both delete and explicit empty-string: Bun's process.env Proxy doesn't
// always propagate `delete` to the real OS environ for child processes.
delete process.env.CLAUDECODE;
process.env.CLAUDECODE = '';
delete process.env.CLAUDECODE;

// Validate required env vars
if (!process.env.TEAM_SERVER_URL) {
  console.error(
    'ERROR: TEAM_SERVER_URL is required for standalone runner mode.\n' +
      'The runtime is stateless and must connect to a central server.\n\n' +
      'Example:\n' +
      '  TEAM_SERVER_URL=http://localhost:3001 RUNNER_AUTH_SECRET=secret bun run src/index.ts\n',
  );
  process.exit(1);
}

const port = runnerPort();
// Also without kill-port (`bun src/index.ts`): the port is shared (`reusePort`),
// so a second runner would start and take over the first one's connection.
refuseHostRunnerPort(port);
// Security: in WS-tunnel-only mode every request arrives via the Socket.IO
// tunnel, so the direct HTTP port does not need to be network-reachable.
// Default it to loopback to avoid exposing the runtime API on all interfaces
// — defense in depth: that port trusts forwarded-identity headers signed with
// this runner's per-runner key (lib/runner-keys.ts), so anyone holding that
// key or the server's root secret could impersonate users on a reachable port
// (see forwarded-identity trust-boundary note). An explicit RUNNER_HOST still
// wins for operators who need otherwise.
const wsTunnelOnly = process.env.WS_TUNNEL_ONLY === 'true' || process.env.WS_TUNNEL_ONLY === '1';
const host = process.env.RUNNER_HOST || (wsTunnelOnly ? '127.0.0.1' : '0.0.0.0');
const clientPort = Number(process.env.CLIENT_PORT) || 5173;
const corsOrigin = process.env.CORS_ORIGIN;

// Resolve client dist directory (works in dev, when installed via npm, and
// beside a standalone executable)
const clientDistDir = standaloneAssetPath(
  resolve(import.meta.dir, '..', '..', 'client', 'dist'),
  'client',
);

// Build the Hono app with all routes and middleware.
const app = new Hono<HonoEnv>();
setupMiddleware(app, { clientPort, corsOrigin });
registerSystemRoutes(app);
registerRoutes(app);

// An API path no route answered is a 404, never the client's index.html: the
// HTML would reach a caller that expects JSON (e.g. a route this process
// predates) as an unreadable "Unexpected token '<'".
app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404));

if (existsSync(clientDistDir)) {
  app.use('/*', serveStatic({ root: clientDistDir }));
  app.get('*', async (c) => {
    return c.html(await Bun.file(join(clientDistDir, 'index.html')).text());
  });
  log.info('Serving static files', { namespace: 'server', dir: clientDistDir });
}

// What a `bun --watch` restart leaves on the global object for the next run.
declare global {
  var __bunServer: { stop(closeActiveConnections?: boolean): void } | undefined;
  var __bunCleanup: (() => Promise<void>) | undefined;
}

// Clean up previous instance on bun --watch restarts.
const prev = globalThis.__bunServer;
const prevCleanup = globalThis.__bunCleanup;
if (prev) {
  prev.stop(true);
  if (prevCleanup) await prevCleanup();
  log.info('Cleaned up previous instance (watch restart)', { namespace: 'server' });
}

// Initialize (service provider, handlers, team mode connection)
await initRuntime(app);

const server = Bun.serve({
  port,
  hostname: host,
  reusePort: true,
  // A queued team-data request may wait up to 30s for the runner gRPC session
  // to reconnect. Keep Bun from aborting that request at its 10s default.
  idleTimeout: 40,
  fetch(req: Request) {
    return app.fetch(req);
  },
});

// ── Shutdown registry ──────────────────────────────────────────
shutdownManager.register('http-server', () => server.stop(true), ShutdownPhase.SERVER);
shutdownManager.register('desktop-stream', async () => {
  const { desktopStream } = await import('./services/desktop-automation/desktop-stream.js');
  desktopStream.stopAll();
});
// Stop the recorders the Device panel's live video started on devices.
shutdownManager.register('device-stream', async () => {
  const { deviceStream } = await import('./services/device-automation/device-stream.js');
  deviceStream.stopAll();
});
// Take the agent's cursor overlays off the user's screen.
shutdownManager.register('desktop-sessions', async () => {
  const { desktopOverlays } = await import('./services/desktop-automation/desktop-overlay.js');
  await desktopOverlays.endAll();
});

shutdownManager.register(
  'process-exit',
  () => {
    if (process.platform === 'win32') {
      try {
        Bun.spawnSync(['cmd', '/c', `taskkill /F /T /PID ${process.pid}`]);
      } catch {}
    }
    process.exit(0);
  },
  ShutdownPhase.FINAL,
  false,
);

// Store for next --watch restart
globalThis.__bunServer = server;
globalThis.__bunCleanup = () => shutdownManager.run('hotReload');

// Graceful shutdown
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info('Shutting down...', { namespace: 'server' });

  const forceExit = setTimeout(() => {
    log.warn('Force exit after timeout', { namespace: 'server' });
    process.exit(1);
  }, 5000);

  await shutdownManager.run('hard');
  clearTimeout(forceExit);
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
// `kill -USR2 <pid>` writes a heap dump (services/heap-diagnostics.ts).
installHeapDiagnostics();

// Catch unhandled errors
process.on('uncaughtException', (err) => {
  log.error('Uncaught exception — keeping server alive', {
    namespace: 'server',
    error: err?.message ?? String(err),
    stack: err?.stack,
  });
});
process.on('unhandledRejection', (reason) => {
  const msg = reason instanceof Error ? reason.message : String(reason);
  log.error('Unhandled rejection — keeping server alive', {
    namespace: 'server',
    error: msg,
    stack: reason instanceof Error ? reason.stack : undefined,
  });
});

log.info(
  `Runner listening on http://${host}:${server.port} (${BUILD_INFO.label}, stateless, server: ${process.env.TEAM_SERVER_URL})`,
  {
    namespace: 'server',
    port: server.port,
    host,
    build: BUILD_INFO.build,
    commit: BUILD_INFO.commit,
    version: BUILD_INFO.version,
  },
);
