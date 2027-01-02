/**
 * Bun host for the central server: validates the shared secrets, initializes
 * the database and auth, composes the HTTP app (`../../app.ts`), starts the
 * realtime and runner transports and background jobs, listens with
 * `Bun.serve`, and owns process lifecycle (signals, shutdown, crash handlers).
 */

import { scheduleRepeating } from '@funny/shared/async';
import { startEventLoopLagMonitor } from '@funny/shared/lib/event-loop-lag';
import { observeSlowSyncCalls } from '@funny/shared/lib/slow-sync-call';

import { createServerApp } from '../../app.js';
import { callerAddress } from '../../lib/client-ip.js';
import { resolveCorsOrigins } from '../../lib/cors-origins.js';
import { ensureDataDir } from '../../lib/data-dir.js';
import { attachFileLogTransport, log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import type { BrowserEvent, BrowserEventSink } from '../../services/runner-ports.js';
import type { RunnerServerComposition } from '../../services/runner-server-composition.js';
import { mountBunAssets } from './assets.js';
import { serveExclusive } from './listen.js';
import { withServerLimits } from './websocket-limits.js';

export interface BunHostOptions {
  /** Built client bundle (`packages/client/dist`), served when it exists. */
  clientDistDir: string;
}

interface RunnerCarrierSlot {
  current: ReturnType<
    typeof import('../../services/grpc/websocket-carrier.js').createRunnerGrpcWebSocketCarrier
  > | null;
}

/**
 * Purges stale runner/activity DB rows and starts the runner gRPC listener and
 * browser namespace. Must run only after the HTTP port is bound exclusively so
 * a duplicate server launch never mutates the live server's database state.
 */
async function startOwnedRunnerTransport(browserEvents: BrowserEventSink): Promise<{
  runnerTransport: RunnerServerComposition | null;
  runnerCarrier: RunnerCarrierSlot['current'];
}> {
  const { purgeAllRunners, purgeStaleRunners } = await import('../../services/runner-manager.js');
  await purgeAllRunners();
  await purgeStaleRunners();

  // Server-run activities still `running` were cut short by the restart
  // (track-funny-actions, design D7). Before the sandbox lifecycle and the
  // factory watcher start, so a new run is never marked.
  const { interruptServerActivities } =
    await import('../../services/activities/server-activities.js');
  await interruptServerActivities();

  const { startRunnerServerComposition } =
    await import('../../services/runner-server-composition.js');
  const runnerTransport = await startRunnerServerComposition(browserEvents);
  const browserRunnerManager = await import('../../services/runner-manager.js');
  const browserProjectRepository = await import('../../services/project-repository.js');
  const { setupBrowserNamespace } = await import('../../services/socketio/browser-namespace.js');
  setupBrowserNamespace({
    presence: runnerTransport?.presence,
    requests: runnerTransport?.requests,
    terminals: runnerTransport?.terminals,
    // Runner selection + certification default to `services/runner-access`
    // (runner-request-isolation); the handlers never pick a runner themselves.
    getRunnerUserId: browserRunnerManager.getRunnerUserId,
    getProjectOwnerId: async (projectId) =>
      (await browserProjectRepository.getProject(projectId))?.userId ?? null,
  });

  const {
    createRunnerGrpcWebSocketCarrier,
    carrierTargetFor,
    unauthenticatedCarrierPolicyFromEnv,
  } = await import('../../services/grpc/websocket-carrier.js');
  const runnerCarrier = runnerTransport
    ? createRunnerGrpcWebSocketCarrier({
        target: carrierTargetFor(runnerTransport.endpoint),
        authenticate: browserRunnerManager.authenticateRunner,
        unauthenticated: unauthenticatedCarrierPolicyFromEnv(),
      })
    : null;
  return { runnerTransport, runnerCarrier };
}

export async function startBunServer(opts: BunHostOptions) {
  // The data dir and the log file are host concerns: nothing creates them on import.
  ensureDataDir();
  attachFileLogTransport();

  // Ensure a RUNNER_AUTH_SECRET exists
  if (!process.env.RUNNER_AUTH_SECRET) {
    log.error('RUNNER_AUTH_SECRET is required. Set it in your .env file.', {
      namespace: 'server',
    });
    process.exit(1);
  }

  // Security CR-1: the shared secrets cross independent trust boundaries
  // (runner↔server, external webhook→runner). Reusing one value across them
  // means compromise of either path leaks both.
  // Refuse to boot when any two are set to the same value.
  {
    const { findDuplicateSecretPairs, findWeakSecrets, MIN_SECRET_LENGTH } =
      await import('../../lib/secret-check.js');
    const presentSecrets = {
      RUNNER_AUTH_SECRET: process.env.RUNNER_AUTH_SECRET,
      INGEST_WEBHOOK_SECRET: process.env.INGEST_WEBHOOK_SECRET,
    };
    const duplicates = findDuplicateSecretPairs(presentSecrets);
    if (duplicates.length > 0) {
      log.error(
        'Shared secrets must be distinct. Generate a fresh value for each with `openssl rand -hex 32`.',
        {
          namespace: 'server',
          duplicates: duplicates.map(([a, b]) => `${a} === ${b}`),
        },
      );
      process.exit(1);
    }

    // Security: RUNNER_AUTH_SECRET is the HMAC key for forwarded-identity
    // signing — a weak value lets a caller forge any user's identity against a
    // runner. Refuse to boot on a too-short shared secret.
    const weak = findWeakSecrets(presentSecrets);
    if (weak.length > 0) {
      log.error(
        `Shared secrets must be at least ${MIN_SECRET_LENGTH} characters. Generate one with \`openssl rand -hex 32\`.`,
        { namespace: 'server', weak },
      );
      process.exit(1);
    }
  }

  // process.event_loop.sync_call: which synchronous call blocked the server.
  observeSlowSyncCalls(metric);

  // ── Always initialize server DB and auth ────────────────
  const { initDatabase } = await import('../../db/index.js');
  const { autoMigrate } = await import('../../db/migrate.js');
  const { initBetterAuth, auth } = await import('../../lib/auth.js');

  const dbResult = await initDatabase();
  if (dbResult.isErr()) {
    log.error(dbResult.error, { namespace: 'db' });
    process.exit(1);
  }
  await autoMigrate();
  await initBetterAuth();
  // Auth instance — used by middleware and route handlers. `any` because the
  // runtime and server auth instances have slightly different types.
  const authInstance: any = auth;

  const { dbDialect } = await import('../../db/index.js');
  log.info(`Server initialized — DB mode: ${dbDialect}`, { namespace: 'server' });

  // ── App ─────────────────────────────────────────────────

  const corsOrigins = resolveCorsOrigins();
  const app = await createServerApp({
    authInstance,
    corsOrigins,
    mountAssets: (a) => mountBunAssets(a, opts.clientDistDir),
  });

  // ── Server ──────────────────────────────────────────────

  const PORT = parseInt(process.env.PORT || '3001', 10);
  // Security CR-7: default to loopback. The auto-generated admin credentials
  // (`~/.funny/admin-password.txt`) are written *after* the server starts
  // listening; binding all interfaces by default opens a window where the
  // stock admin/admin race is reachable from the LAN/internet. Operators who
  // genuinely want remote exposure set HOST=0.0.0.0 explicitly.
  const { resolveHost } = await import('../../lib/host-default.js');
  const HOST = resolveHost(process.env.HOST);

  // Initialize Socket.IO server with Bun-native engine
  const { createSocketIOServer, closeSocketIO, SOCKETIO_MAX_MESSAGE_BYTES } =
    await import('../../services/socketio.js');
  const { engine: socketEngine, browserEvents } = createSocketIOServer(authInstance, corsOrigins);

  // Runners outside the private network reach the gRPC listener through a
  // WebSocket carrier on this public origin (see services/grpc/websocket-carrier.ts).
  const { routeRunnerCarrier, withRunnerCarrier } =
    await import('../../services/grpc/websocket-carrier.js');

  const runnerCarrierRef: RunnerCarrierSlot = { current: null };
  // Shared by this listener and the reverse-link one: the engine handler (idle
  // timeout) with the server's own body and payload limits; the `websocket`
  // lifecycle is shared with the runner carrier.
  const serveOptions = withServerLimits(socketEngine.handler(), SOCKETIO_MAX_MESSAGE_BYTES, (ws) =>
    withRunnerCarrier(ws, runnerCarrierRef),
  );
  let runnerTransport: RunnerServerComposition | null = null;
  let ready = false;

  // `any` WebSocket data: one server hosts Socket.IO sockets and runner carrier sockets.
  // Exclusive bind (./listen.ts) BEFORE mutating DB state or opening gRPC: a
  // second process on this port fails here without marking the live server's
  // runners offline, interrupting its activities, or starting background jobs.
  const server = serveExclusive<any>({
    ...serveOptions,
    port: PORT,
    hostname: HOST,
    async fetch(req, server) {
      if (!ready) return new Response('Server starting', { status: 503 });
      // Handle Socket.IO requests BEFORE Hono — WebSocket upgrades need
      // direct access to Bun's server.upgrade(), which returns undefined
      // (Hono always expects a Response, so it can't handle upgrades).
      const url = new URL(req.url);
      if (url.pathname.startsWith('/socket.io/')) {
        return socketEngine.handleRequest(req, server);
      }
      const carried = routeRunnerCarrier(
        req,
        server,
        runnerCarrierRef.current,
        // Behind a trusted proxy every runner has the proxy's peer address; use
        // the forwarded client address so they do not share one cap.
        callerAddress(req.headers, server.requestIP(req)?.address) ?? '',
      );
      if (carried !== null) return carried;
      return app.fetch(req, {
        runnerRequests: runnerTransport?.requests,
        runnerPresence: runnerTransport?.presence,
        browserEvents,
        IP: server.requestIP(req),
      });
    },
  });

  try {
    const owned = await startOwnedRunnerTransport(browserEvents);
    runnerTransport = owned.runnerTransport;
    runnerCarrierRef.current = owned.runnerCarrier;
    ready = true;
  } catch (error) {
    server.stop(true);
    throw error;
  }
  const runnerCarrier = runnerCarrierRef.current;
  const appEnv = {
    runnerRequests: runnerTransport?.requests,
    runnerPresence: runnerTransport?.presence,
    browserEvents,
  };

  log.info(`funny-server running on http://${HOST}:${PORT}`, {
    namespace: 'server',
  });

  // Thread search: loading its module here makes a broken import fail at
  // startup, not on the first search.
  (await import('../../services/search-repository.js')).startMessageSearchTextBackfill();

  // Automations: the server owns the cron and dispatches each run to the
  // automation owner's runner (services/automation-scheduler.ts). Started only
  // after the exclusive bind above, so this process is the port's only owner.
  const automationScheduler = await import('../../services/automation-scheduler.js');
  // Expires unanswered secret requests (agent-secret-requests).
  let secretRequestExpiry: { stop(): void } | null = null;
  if (runnerTransport) {
    const ports = { requests: runnerTransport.requests, presence: runnerTransport.presence };
    await automationScheduler.startAutomationScheduler({ ports });
    await configureAgentRequests(ports, browserEvents);
    const { startSecretRequests } = await import('../../services/secret-requests/index.js');
    secretRequestExpiry = startSecretRequests({ ports });
    await startServerJobs(ports, browserEvents);
  }
  // Cleanups too slow for a startup migration, in batches once listening.
  const deferredCleanups = (await import('../../db/deferred-cleanups.js')).startDeferredCleanups();

  // Sandboxes that cannot reach this server get dialed into (reverse runner
  // link); their traffic enters through a separate loopback listener so it is
  // never mistaken for a local caller (see reverse-link/listener.ts).
  const { startReverseLinkListener } =
    await import('../../services/thread-sandboxes/reverse-link/listener.js');
  const reverseLinkListener = runnerTransport
    ? startReverseLinkListener({
        serve: serveOptions,
        fetch(req, server, ip) {
          const carried = routeRunnerCarrier(req, server, runnerCarrier, ip.address);
          if (carried !== null) return carried;
          return app.fetch(req, { ...appEnv, IP: ip });
        },
      })
    : null;

  // Thread sandboxes: stop idle ones, wake stopped ones on demand.
  const sandboxLifecycle = await import('../../services/thread-sandboxes/sandbox-lifecycle.js');
  if (runnerTransport) {
    sandboxLifecycle.startSandboxLifecycle({
      presence: runnerTransport.presence,
      requests: runnerTransport.requests,
      browserEvents,
      reverseLinkTarget: reverseLinkListener?.target,
    });
  }

  // Native runner transport uses a dedicated HTTP/2 listener and is disabled by
  // default. The deployment ingress terminates public TLS before forwarding to
  // this listener; bearer metadata is authenticated at the transport boundary.
  // ── Runner status monitor (debug) ────────────────────────
  // Socket.IO handles heartbeats natively (pingInterval/pingTimeout),
  // so we only check periodically for DB↔connection state mismatches.
  const RUNNER_STATUS_INTERVAL_MS = 30_000;
  let runnerStatusMonitor: ReturnType<typeof scheduleRepeating> | null = null;
  let lastRunnerStateHash = '';
  const runnerStatusMonitorEnabled = process.env.FUNNY_RUNNER_STATUS_MONITOR === 'true';

  if (process.env.NODE_ENV !== 'production' && runnerStatusMonitorEnabled) {
    runnerStatusMonitor = scheduleRepeating(async () => {
      try {
        const browserEvents = await import('../../services/browser-events.js');
        const rm = await import('../../services/runner-manager.js');
        const stats = browserEvents.getRelayStats();
        const allRunners = await rm.listRunners();
        const presence = runnerTransport?.presence;

        const connectedCount = (await presence?.availableRunnerCount()) ?? 0;
        if (allRunners.length === 0 && !connectedCount) return; // nothing to report

        const runnerDetails = await Promise.all(
          allRunners.map(async (r) => ({
            id: r.runnerId.slice(0, 8),
            name: r.name,
            dbStatus: r.status,
            connected: (await presence?.isAvailable(r.runnerId)) ?? false,
            lastHb: r.lastHeartbeatAt,
            threads: r.activeThreadCount,
            projects: r.assignedProjectIds.length,
          })),
        );

        // Warn when there's a mismatch between Socket.IO connection and DB status
        const hasIssue = runnerDetails.some(
          (r) =>
            (r.dbStatus === 'online' && !r.connected) || (r.dbStatus === 'offline' && r.connected),
        );

        // Only log when state changes or there's an issue
        const stateHash = JSON.stringify(
          runnerDetails.map((r) => `${r.id}:${r.dbStatus}:${r.connected}`),
        );
        if (stateHash === lastRunnerStateHash && !hasIssue) return;
        lastRunnerStateHash = stateHash;

        const level = hasIssue ? 'warn' : 'info';
        log[level]('Runner status', {
          namespace: 'runner-monitor',
          runners: connectedCount,
          browsers: stats.browserClients,
          runnerDetails: JSON.stringify(runnerDetails),
        });
      } catch {
        // Ignore — DB may not be ready yet
      }
    }, RUNNER_STATUS_INTERVAL_MS);
  }

  // process.event_loop.lag: the moments the server answered nobody.
  const lagMonitor = startEventLoopLagMonitor(metric);

  // ── Graceful shutdown ────────────────────────────────────
  let shuttingDown = false;
  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info('Shutting down…', { namespace: 'server' });

    // Stop runner status monitor
    runnerStatusMonitor?.stop();
    lagMonitor.stop();
    secretRequestExpiry?.stop();
    spawnRequestSweep?.stop();
    deferredCleanups.stop();
    await runnerStatusMonitor?.done;

    // Force exit after 5 seconds if graceful shutdown hangs
    const forceExit = setTimeout(() => {
      log.warn('Force exit after timeout', { namespace: 'server' });
      process.exit(1);
    }, 5000);

    // Stop firing automations and factory polls before the runner transport goes away
    automationScheduler.stopAutomationScheduler();
    await stopServerJobs();
    // Cancelled sandbox setups destroy their machines (bounded wait, under forceExit).
    await sandboxLifecycle.stopSandboxLifecycle();

    // Close Socket.IO connections
    await closeSocketIO();

    // Stop accepting new runner gRPC streams and drain existing handlers.
    if (runnerTransport) await runnerTransport.shutdown();

    // Stop accepting new connections (don't wait for in-flight)
    server.stop();
    reverseLinkListener?.stop();

    // Close the server DB connection
    try {
      const { closeDatabase } = await import('../../db/index.js');
      await closeDatabase();
    } catch {
      // Already closed or not initialized
    }

    clearTimeout(forceExit);
    log.info('Shutdown complete', { namespace: 'server' });
    process.exit(0);
  }

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  // Catch unhandled errors — keep server alive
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

  return { app, server };
}

/**
 * What an agent asks the server to start on a runner: messages to another
 * thread (thread-to-thread-messages), threads in another project
 * (agent-spawn-thread), stage moves of another thread (funny_thread_set_stage)
 * and the removal of its queued messages (funny_remove_queued_message).
 */
let spawnRequestSweep: { stop(): void } | null = null;

async function configureAgentRequests(
  ports: import('../../services/runner-thread-launcher.js').RunnerPorts,
  browserEvents: import('../../services/runner-ports.js').BrowserEventSink,
): Promise<void> {
  const { configureThreadMessages } = await import('../../services/thread-messages/index.js');
  configureThreadMessages({ ports, browserEvents });
  const { configureAgentSpawnThread, startApprovedSpawn } =
    await import('../../services/agent-spawn-thread.js');
  configureAgentSpawnThread({ ports, browserEvents });
  // Threads an agent asked to start on another runner, waiting for their owner.
  const { startSpawnRequests } = await import('../../services/spawn-requests/index.js');
  spawnRequestSweep = startSpawnRequests({ ports, start: startApprovedSpawn });
  const { configureAgentThreadStage } = await import('../../services/agent-thread-stage.js');
  configureAgentThreadStage({ browserEvents, ports });
  const { configureAgentThreadQueue } = await import('../../services/agent-thread-queue.js');
  configureAgentThreadQueue({ browserEvents });
}

/**
 * The server's own background jobs that need runners: the issue factory, the
 * workflow runs and the storage cleanup (startup, hourly and on policy change; storage-cleanup).
 */
let stopRepoAutomationSync: (() => void) | null = null;
let stopOrphanedWorkSweep: (() => void) | null = null;
let stopCrewWakes: (() => void) | null = null;
let stopPulseWatcher: (() => void) | null = null;

async function startServerJobs(
  ports: import('../../services/runner-thread-launcher.js').RunnerPorts,
  browserEvents: BrowserEventSink,
): Promise<void> {
  await startIssueFactory(ports, browserEvents);
  const { createRunnerGateway, startWorkflowRuns } =
    await import('../../services/workflow-runs/index.js');
  const { createThreadsPort } = await import('../../trpc/ports/threads.js');
  startWorkflowRuns({
    runner: createRunnerGateway(ports),
    toBrowser: (userId, event) => browserEvents.toUser(userId, event),
    lifecycle: createThreadsPort(browserEvents, { runnerPorts: ports }),
  });
  const { startStorageCleanup } = await import('../../services/storage-cleanup/index.js');
  startStorageCleanup(ports, browserEvents);
  const { startRepoAutomationSync } = await import('../../services/repo-automations/index.js');
  stopRepoAutomationSync = startRepoAutomationSync();
  const { startOrphanedWorkSweep } = await import('../../services/orphaned-work.js');
  stopOrphanedWorkSweep = startOrphanedWorkSweep(browserEvents);
  const { startCrewWakes } = await import('../../services/thread-crews/index.js');
  stopCrewWakes = startCrewWakes(ports);
  const { startPulseWatcher } = await import('../../services/pulse/index.js');
  stopPulseWatcher = startPulseWatcher(ports, browserEvents);
}

/** Stops the jobs `startServerJobs` started, before the runner transport goes away. */
async function stopServerJobs(): Promise<void> {
  stopRepoAutomationSync?.();
  stopOrphanedWorkSweep?.();
  stopCrewWakes?.();
  stopPulseWatcher?.();
  (await import('../../services/storage-cleanup/index.js')).stopStorageCleanup();
  const { stopFactoryWatcher } = await import('../../services/factory/engine/index.js');
  stopFactoryWatcher();
  await (await import('../../services/workflow-runs/index.js')).stopWorkflowRuns();
}

/**
 * Issue factory: the server polls each enabled factory's repo for labelled
 * issues and runs its flow as the enabler, on their runner or in their sandbox
 * (services/factory/engine/factory-watcher.ts).
 */
async function startIssueFactory(
  ports: import('../../services/runner-thread-launcher.js').RunnerPorts,
  browserEvents: { toUser(userId: string, event: BrowserEvent): void },
): Promise<void> {
  const { startFactoryWatcher } = await import('../../services/factory/engine/index.js');
  const { resolveFactoryHost } = await import('../../services/factory/engine/index.js');
  const { instrumentGithubFetch } = await import('../../lib/github-fetch-telemetry.js');
  const { factoryBaseBranchOf } = await import('../../services/factory/settings/index.js');
  const { sandboxServerLauncher } =
    await import('../../services/thread-sandboxes/sandbox-server-launch.js');
  const { reconcileFactoryFlowSetups } = await import('../../services/factory/engine/index.js');
  const { createFactoryRunControl } = await import('../../services/factory/engine/index.js');
  const { sandboxRunnerBuildUnavailable } =
    await import('../../services/thread-sandboxes/sandbox-launch.js');
  const { backfillEndedRunCosts } = await import('../../services/factory/runs/index.js');
  const runControl = createFactoryRunControl();
  // Openspec factory-outcomes-over-time (D1): the cost of runs that ended before.
  void backfillEndedRunCosts();
  await startFactoryWatcher({
    ports,
    github: resolveFactoryHost({
      ports,
      baseBranchOf: factoryBaseBranchOf,
      fetch: instrumentGithubFetch(),
    }),
    launchSandbox: sandboxServerLauncher(ports, browserEvents),
    sandboxUnavailable: sandboxRunnerBuildUnavailable,
    browserEvents,
    reconcileFlowSetups: reconcileFactoryFlowSetups,
    resumeBlockedCi: (run) => runControl.resumeBlockedCi(run.factoryId, run.id).unwrapOr(false),
    prepareWorktrees: true,
  });
}
