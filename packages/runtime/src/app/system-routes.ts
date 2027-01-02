import { existsSync } from 'fs';
import { join } from 'path';

import { resetClaudeExecutableCache } from '@funny/core/agents/claude-executable';
import { getNativeGit } from '@funny/core/git';
import type { AgentProvider } from '@funny/shared';
import { sleep } from '@funny/shared/async';
import { errorMessage } from '@funny/shared/errors';
import { buildChildEnv } from '@funny/shared/lib/child-env';
import {
  getDefaultModel,
  getProviderModels,
  getProviderModelsWithLabels,
  PROVIDER_LABELS,
  PROVIDER_KEY_REGISTRY,
} from '@funny/shared/models';
import type { ProviderManifest } from '@funny/shared/provider-manifest';
import { getManifest } from '@funny/shared/provider-manifests';
import type { Context, Hono } from 'hono';

import { DATA_DIR } from '../lib/data-dir.js';
import { log } from '../lib/logger.js';
import { isString } from '../lib/value-guards.js';
import { loadProviderKeyEnv } from '../services/agent-startup/agent-env.js';
import { advertiseProviderState } from '../services/provider-advertisement.js';
import {
  isInstallableProvider,
  providerSetupStatus,
  startProviderInstall,
} from '../services/provider-setup.js';
import { getServices } from '../services/service-registry.js';
import { wsBroker } from '../services/ws-broker.js';
import type { HonoEnv } from '../types/hono-env.js';
import { resolveClaudeProfileRouteOptions } from '../utils/agent-profile-options.js';
import {
  getAvailableProviders,
  providerCommandInstalled,
  resetProviderCache,
  type ProviderAvailability,
} from '../utils/provider-detection.js';
import { readCargoVersion } from '../utils/rust-toolchain.js';
import { NATIVE_GIT_DIR } from './native-git-status.js';
import { registerProviderAccountRoutes } from './provider-account-routes.js';

/**
 * Mounts the runtime's "system" endpoints (health, available shells, pi /
 * cursor model discovery, setup status, native-git build, bootstrap).
 * Pulled out of app.ts so the bootstrap file doesn't need cargo detection,
 * fs/path, provider-detection, or shared/models utilities.
 */
/** 401 for a request with no signed-in user; null when there is one. */
function refuseAnonymous(c: Context<HonoEnv>): Response | null {
  return c.get('userId') ? null : c.json({ ok: false, error: 'Unauthorized' }, 401);
}

/** The JSON body, or a 400 when it does not parse. */
async function readJsonOrRefuse<Body>(c: Context<HonoEnv>): Promise<Body | Response> {
  try {
    return await c.req.json();
  } catch {
    return c.json({ ok: false, error: 'invalid body' }, 400);
  }
}

function isProviderId(id: unknown): id is string {
  return isString(id) && id.length > 0;
}

/** The body's provider `id` for a signed-in caller, or the response refusing the request. */
async function providerIdFrom(c: Context<HonoEnv>): Promise<string | Response> {
  const refused = refuseAnonymous(c);
  if (refused) return refused;
  const body = await readJsonOrRefuse<{ id?: unknown }>(c);
  if (body instanceof Response) return body;
  return isProviderId(body.id) ? body.id : c.json({ ok: false, error: 'id required' }, 400);
}

/** Runs `handler` for the route's `:sessionId` when a user is signed in. */
async function withExternalSession(
  c: Context<HonoEnv>,
  handler: (route: { sessionId: string; userId: string }) => Response | Promise<Response>,
): Promise<Response> {
  const userId = c.get('userId');
  if (!userId) return c.json({ error: 'Unauthorized' }, 401);
  // SAFETY: only used on routes whose path declares :sessionId.
  return handler({ sessionId: c.req.param('sessionId') as string, userId });
}

/** The realtime events a native-git build sends to the user who started it. */
type NativeGitBuildEventType = 'native-git:build_status' | 'native-git:build_output';

type NativeGitBuildEventData =
  | { status: 'building' }
  | { status: 'completed' | 'failed'; exitCode: number }
  | { text: string; channel: string };

export function registerSystemRoutes(app: Hono<HonoEnv>): void {
  registerHealthRoutes(app);
  registerExternalSessionRoutes(app);
  registerModelDiscoveryRoutes(app);
  registerProviderSetupRoutes(app);
  registerProviderAccountRoutes(app);
  registerProviderExtensionRoutes(app);
  registerSetupStatusRoute(app);
  registerNativeGitBuildRoute(app);
  registerBootstrapRoute(app);
}

function registerHealthRoutes(app: Hono<HonoEnv>): void {
  app.get('/api/health', (c) => {
    return c.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  app.get('/api/system/shells', (c) => {
    // SAFETY: the specifier is the module named in the type, loaded lazily so
    // the health route does not import the shell detector at startup.
    const { detectShells } =
      require('../services/shell-detector.js') as typeof import('../services/shell-detector.js');
    return c.json({ shells: detectShells() });
  });
}

function registerExternalSessionRoutes(app: Hono<HonoEnv>): void {
  app.get('/api/system/claude-code/external-sessions', async (c) => {
    const userId = c.get('userId');
    if (!userId) return c.json({ error: 'Unauthorized' }, 401);

    const projectId = c.req.query('projectId') ?? null;
    const { syncExternalClaudeSessionThreads } =
      await import('../services/external-claude-sessions.js');
    const result = await syncExternalClaudeSessionThreads({
      userId,
      projectId,
    });
    return c.json({ sessions: [], syncedThreadIds: result.threadIds });
  });

  app.get('/api/system/claude-code/external-sessions/:sessionId', (c) =>
    withExternalSession(c, async ({ sessionId }) => {
      const { readExternalClaudeTranscript } =
        await import('../services/external-claude-sessions.js');
      const transcript = await readExternalClaudeTranscript(sessionId);
      if (!transcript) return c.json({ error: 'External Claude Code session not found' }, 404);
      return c.json({ transcript });
    }),
  );

  app.post('/api/system/claude-code/external-sessions/:sessionId/import', (c) =>
    withExternalSession(c, async ({ sessionId, userId }) => {
      // SAFETY: only `projectId` is read, typed `unknown`, and checked with
      // isString before use; a body that is not JSON becomes `{}`.
      const body = (await c.req.json().catch(() => ({}))) as {
        projectId?: unknown;
      };
      const projectId = isString(body.projectId) ? body.projectId : null;
      const { importExternalClaudeSession } =
        await import('../services/external-claude-sessions.js');
      const result = await importExternalClaudeSession({
        sessionId,
        userId,
        projectId,
      });
      if (!result.ok) {
        // SAFETY: importExternalClaudeSession fails only with 400 (bad session
        // id or project) or 404 (session not found or another user's).
        return c.json({ error: result.error }, result.status as 400 | 404);
      }
      return c.json({
        imported: result.imported,
        thread: result.thread,
      });
    }),
  );

  app.post('/api/system/claude-code/external-sessions/:sessionId/dismiss', (c) =>
    withExternalSession(c, async ({ sessionId }) => {
      const { dismissExternalClaudeSession } =
        await import('../services/external-claude-sessions.js');
      if (!dismissExternalClaudeSession(sessionId)) {
        return c.json({ error: 'Invalid Claude Code session ID' }, 400);
      }
      return c.json({ ok: true });
    }),
  );
}

const DISCOVERY_RETRY_DELAY_MS = 500;
const RETRIED_DISCOVERY_FAILURES: ReadonlySet<string> = new Set(['no_models', 'agent_error']);

/**
 * Failures that say nothing of the next attempt. They are never kept: a kept one
 * took the provider out of the model picker for the cache's fifteen minutes,
 * page reloads included. A missing CLI or sign-in is a state, and is kept.
 */
function isPassingFailure(reason: string): boolean {
  return RETRIED_DISCOVERY_FAILURES.has(reason) || reason === 'timeout';
}

/**
 * A provider's models. A provider whose CLI is not on this runner is answered
 * without starting anything: every page load asks every dynamic provider, and
 * each missing CLI used to cost a spawned shell and a misleading `agent_error`.
 */
async function discoverModels(
  provider: string,
  manifest: ProviderManifest | undefined,
  userId: string | undefined,
) {
  const { discoverAcpModels, discoverPiModels } = await import('@funny/core/agents');
  if (provider === 'pi' || !manifest) return discoverPiModels();
  if (!providerCommandInstalled(manifest.spawn)) {
    return {
      ok: false as const,
      reason: 'spawn_failed' as const,
      message: `${manifest.label} is not installed on this runner`,
    };
  }
  // The key saved in funny may be the provider's only credential on this runner.
  const env =
    userId && manifest.auth.mode === 'provider-key'
      ? await loadProviderKeyEnv(userId, provider)
      : undefined;
  const first = await discoverAcpModels(manifest, { env });
  // An installed CLI sometimes answers an empty list, or fails to start its
  // session, and answers well a moment later (seen with Antigravity): ask again.
  if (first.ok || !RETRIED_DISCOVERY_FAILURES.has(first.reason)) return first;
  await sleep(DISCOVERY_RETRY_DELAY_MS);
  return discoverAcpModels(manifest, { env });
}

function registerModelDiscoveryRoutes(app: Hono<HonoEnv>): void {
  // Dynamic model discovery. Pi uses its native SDK; dynamic ACP providers use
  // manifest-driven ACP probing. The `:provider` param keeps existing URLs
  // (`/api/system/pi/models`, etc.) working unchanged. Static-catalog and
  // unknown providers get a 404.
  type ModelsDiscoveryPayload =
    | {
        ok: true;
        models: unknown;
        currentModelId: unknown;
        discoveredAt: number;
      }
    | {
        ok: false;
        reason: string;
        message: string | null;
        discoveredAt: number;
      };

  const MODELS_TTL_MS = 15 * 60_000;
  const modelsCache = new Map<string, { at: number; payload: ModelsDiscoveryPayload }>();
  const modelsInflight = new Map<string, Promise<ModelsDiscoveryPayload>>();

  const runDiscovery = (
    provider: string,
    manifest: ReturnType<typeof getManifest>,
    userId: string | undefined,
  ): Promise<ModelsDiscoveryPayload> => {
    const existing = modelsInflight.get(provider);
    if (existing) return existing;

    const promise = (async () => {
      const result = await discoverModels(provider, manifest, userId);
      const payload = result.ok
        ? {
            ok: true as const,
            models: result.models,
            currentModelId: result.currentModelId,
            discoveredAt: Date.now(),
          }
        : {
            ok: false as const,
            reason: result.reason,
            message: result.message ?? null,
            discoveredAt: Date.now(),
          };
      // The last good list, if any, stays served after a passing failure.
      if (payload.ok || !isPassingFailure(payload.reason)) {
        modelsCache.set(provider, { at: Date.now(), payload });
      }
      if (!result.ok) {
        // A provider that is not installed (or not signed in) is how most
        // runners are, asked on every page load: a state, not a fault. Any other
        // failure is worth a warning.
        const steady = result.reason === 'spawn_failed' || result.reason === 'auth_required';
        const fields = {
          namespace: `${provider}-discover`,
          reason: result.reason,
          message: result.message,
        };
        if (steady) log.info('model discovery unavailable', fields);
        else log.warn('model discovery failed', fields);
      } else {
        log.info('model discovery ok', {
          namespace: `${provider}-discover`,
          count: result.models.length,
        });
      }
      return payload;
    })();

    modelsInflight.set(provider, promise);
    const clear = () => {
      if (modelsInflight.get(provider) === promise) modelsInflight.delete(provider);
    };
    promise.then(clear, clear);
    return promise;
  };

  app.get('/api/system/:provider/models', async (c) => {
    const provider = c.req.param('provider');
    const manifest = getManifest(provider);
    if (provider !== 'pi' && (!manifest || manifest.models.kind !== 'dynamic')) {
      return c.json(
        {
          ok: false,
          reason: 'unknown_provider',
          message: `No dynamic model discovery for '${provider}'`,
        },
        404,
      );
    }

    const userId = c.get('userId');
    const refresh = c.req.query('refresh') === '1' || c.req.query('refresh') === 'true';
    const cached = modelsCache.get(provider);
    if (!refresh && cached) {
      if (Date.now() - cached.at >= MODELS_TTL_MS) {
        // Stale-while-revalidate: serve the last discovery immediately and
        // refresh in the background so UI requests never block on ACP probing.
        void runDiscovery(provider, manifest, userId).catch(() => {});
      }
      return c.json(cached.payload);
    }

    const payload = await runDiscovery(provider, manifest, userId);
    return c.json(payload);
  });

  // (opencode model discovery is served by the generic `/api/system/:provider/models`
  // route above — master's separate opencode route was dropped in the merge.)
}

function registerProviderSetupRoutes(app: Hono<HonoEnv>): void {
  app.get('/api/system/providers/:provider/setup', async (c) => {
    if (!c.get('userId')) return c.json({ error: 'Unauthorized' }, 401);
    const provider = c.req.param('provider');
    const keys = PROVIDER_KEY_REGISTRY.filter(
      (key) => key.envVar && key.requiredByProviders?.includes(provider),
    );
    const configured = (
      await Promise.all(
        keys.map((key) => getServices().profile.getProviderKey(c.get('userId'), key.id)),
      )
    ).some(Boolean);
    const profileOptions = await resolveClaudeProfileRouteOptions({
      provider,
      projectId: c.req.query('projectId'),
      userId: c.get('userId'),
    });
    const status = await providerSetupStatus(provider, configured, profileOptions);
    // The read detected the providers again (a Claude Code the user installed
    // themselves, then "Check again"): the server hears of it before the answer,
    // so the model picker the client refreshes next already offers it.
    if (status.state !== 'installing') await advertiseProviderState();
    return c.json(status);
  });

  app.post('/api/system/providers/:provider/setup', async (c) => {
    if (!c.get('userId')) return c.json({ error: 'Unauthorized' }, 401);
    const provider = c.req.param('provider');
    if (!isInstallableProvider(provider)) {
      return c.json({ error: 'This provider requires manual setup.' }, 400);
    }
    const profileOptions = await resolveClaudeProfileRouteOptions({
      provider,
      projectId: c.req.query('projectId'),
      userId: c.get('userId'),
    });
    if (!startProviderInstall(provider, advertiseProviderState)) {
      return c.json({ error: 'Another provider installation is in progress. Retry shortly.' }, 409);
    }
    return c.json(await providerSetupStatus(provider, false, profileOptions), 202);
  });
}

function registerProviderExtensionRoutes(app: Hono<HonoEnv>): void {
  // ── Provider extensions (runner-owned; provider-install-ui §2) ─────────────
  // Install / remove an ACP provider extension into THIS runner's extensions
  // dir. The server proxies `/api/*` here, so a UI install lands on the runner
  // (the runner-owned trust model). The install response discloses the binary
  // the provider will launch.
  const providerExtDir = () => join(DATA_DIR, 'extensions');

  app.post('/api/system/providers/install', async (c) => {
    const refused = refuseAnonymous(c);
    if (refused) return refused;
    const raw = await readJsonOrRefuse<{
      git?: string;
      path?: string;
      ref?: string;
      subdir?: string;
    }>(c);
    if (raw instanceof Response) return raw;
    const body = raw;
    const agents = await import('@funny/core/agents');
    let result;
    if (isString(body.git) && body.git.trim()) {
      result = await agents.installProviderExtensionFromGit(
        body.git.trim(),
        { ref: body.ref, subdir: body.subdir },
        providerExtDir(),
      );
    } else if (isString(body.path) && body.path.trim()) {
      result = agents.installProviderExtensionFromPath(body.path.trim(), providerExtDir());
    } else {
      return c.json({ ok: false, error: 'provide a `git` or `path` source' }, 400);
    }
    if (!result.ok) {
      log.warn('provider extension install failed', {
        namespace: 'provider-install',
        error: result.error,
      });
      return c.json({ ok: false, error: result.error }, 400);
    }
    const m = result.loaded.manifest;
    log.info('provider extension installed', {
      namespace: 'provider-install',
      id: result.loaded.id,
    });
    return c.json({
      ok: true,
      provider: {
        id: result.loaded.id,
        label: m.label,
        dirName: result.loaded.dirName,
        // Disclosure: the binary this provider will launch on the runner.
        spawn: { command: m.spawn.command, args: m.spawn.args },
      },
    });
  });

  app.post('/api/system/providers/remove', async (c) => {
    const id = await providerIdFrom(c);
    if (id instanceof Response) return id;
    const body = { id };
    const agents = await import('@funny/core/agents');
    const res = agents.removeProviderExtensionById(providerExtDir(), body.id);
    if (!res.ok) return c.json({ ok: false, error: res.error }, 400);
    log.info('provider extension removed', {
      namespace: 'provider-install',
      id: body.id,
    });
    return c.json({ ok: true, id: body.id });
  });

  // ── Built-in provider toggle (lean-core §4) ────────────────────────────────
  // Enable/disable a gated-off BUILT-IN ACP provider live (no restart). Session-
  // scoped: the persisted source of truth is FUNNY_PROVIDERS, so a toggle is
  // reset on runner restart (persistence is deferred — lean-core §6.2). The
  // change is advertised to the server before the answer.
  const toggleBuiltin = async (c: Context<HonoEnv>, enable: boolean) => {
    const id = await providerIdFrom(c);
    if (id instanceof Response) return id;
    const body = { id };
    const agents = await import('@funny/core/agents');
    if (!enable && agents.isLastEnabledProvider(body.id)) {
      return c.json({ ok: false, error: 'At least one provider has to stay enabled' }, 409);
    }
    const ok = enable
      ? agents.enableBuiltinProvider(body.id)
      : agents.disableBuiltinProvider(body.id);
    if (!ok) return c.json({ ok: false, error: `${body.id} is not a built-in provider` }, 400);
    const active = agents.getBuiltinSelection();
    // Persist the selection per-user so it survives a runner restart
    // (provider-toggle persistence). Best-effort: a standalone runner with no
    // server connection keeps the previous session-only behavior.
    try {
      const { remoteSetActiveBuiltinProviders } =
        await import('../services/remote-project-identity-client.js');
      await remoteSetActiveBuiltinProviders(active);
    } catch (err) {
      log.warn('Failed to persist built-in provider selection', {
        namespace: 'provider-install',
        id: body.id,
        error: errorMessage(err),
      });
    }
    await advertiseProviderState();
    log.info(`built-in provider ${enable ? 'enabled' : 'disabled'}`, {
      namespace: 'provider-install',
      id: body.id,
    });
    return c.json({ ok: true, id: body.id, active });
  };

  app.post('/api/system/providers/enable-builtin', (c) => toggleBuiltin(c, true));
  app.post('/api/system/providers/disable-builtin', (c) => toggleBuiltin(c, false));
}

/** One provider of `/api/setup/status`. A Claude model in `dropped` (too new for the runner's Claude Code) is not offered. */
function providerStatusEntry(
  name: AgentProvider,
  info: ProviderAvailability,
  dropped: ReadonlySet<string>,
) {
  const models = info.available ? getProviderModels(name).filter((m) => !dropped.has(m)) : [];
  const modelsWithLabels = info.available
    ? getProviderModelsWithLabels(name).filter((m) => !dropped.has(m.value))
    : [];
  return {
    available: info.available,
    sdkAvailable: info.sdkAvailable,
    cliAvailable: info.cliAvailable,
    cliPath: info.cliPath ?? null,
    cliVersion: info.cliVersion ?? null,
    error: info.error ?? null,
    label: PROVIDER_LABELS[name] ?? name,
    defaultModel: info.available ? getDefaultModel(name) : null,
    models,
    modelsWithLabels,
    source: info.source ?? null,
    warning: info.warning ?? null,
    droppedModels: info.droppedModels ?? [],
  };
}

function registerSetupStatusRoute(app: Hono<HonoEnv>): void {
  app.get('/api/setup/status', async (c) => {
    resetProviderCache();
    resetClaudeExecutableCache();
    const providers = await getAvailableProviders();
    // What was just detected again is what the server should offer.
    await advertiseProviderState();

    const dropped = new Set(providers.get('claude')?.droppedModels?.map((d) => d.model));
    const providerInfo = Object.fromEntries(
      Array.from(providers, ([name, info]) => [name, providerStatusEntry(name, info, dropped)]),
    );

    const claude = providers.get('claude');

    const nativeGitLoaded = getNativeGit() !== null;
    const nativeGitDisabled = process.env.FUNNY_DISABLE_NATIVE_GIT === '1';
    const hasCargoToml = existsSync(join(NATIVE_GIT_DIR, 'Cargo.toml'));

    const rustVersion = await readCargoVersion();
    const rustAvailable = rustVersion !== null;

    const platform = `${process.platform}-${process.arch}`;

    return c.json({
      providers: providerInfo,
      claudeCli: {
        available: claude?.cliAvailable ?? false,
        path: claude?.cliPath ?? null,
        error: !claude?.cliAvailable ? (claude?.error ?? 'Not available') : null,
        version: claude?.cliVersion ?? null,
        source: claude?.source ?? null,
        warning: claude?.warning ?? null,
        droppedModels: claude?.droppedModels ?? [],
      },
      agentSdk: {
        available: claude?.sdkAvailable ?? false,
      },
      nativeGit: {
        loaded: nativeGitLoaded,
        disabled: nativeGitDisabled,
        rustAvailable,
        rustVersion,
        platform,
        canBuild: rustAvailable && hasCargoToml,
      },
    });
  });
}

function registerNativeGitBuildRoute(app: Hono<HonoEnv>): void {
  let nativeGitBuildInProgress = false;
  app.post('/api/system/build-native-git', async (c) => {
    const userId = c.get('userId');
    if (!userId) return c.json({ error: 'Unauthorized' }, 401);

    if (nativeGitBuildInProgress) {
      return c.json({ error: 'Build already in progress' }, 409);
    }

    if (!existsSync(join(NATIVE_GIT_DIR, 'Cargo.toml'))) {
      return c.json({ error: 'native-git package not found' }, 404);
    }

    // Claim the build before awaiting cargo, so two concurrent requests cannot
    // both pass the in-progress check while the first one is still checking.
    nativeGitBuildInProgress = true;
    if ((await readCargoVersion()) === null) {
      nativeGitBuildInProgress = false;
      return c.json({ error: 'Rust toolchain not available' }, 400);
    }

    const emitBuild = (type: NativeGitBuildEventType, data: NativeGitBuildEventData) => {
      // SAFETY: the native-git build events are not in the shared WSEvent
      // union; the broker forwards any event to the user's sockets unchanged,
      // and the settings screen listens for these two types by name.
      wsBroker.emitToUser(userId, { type, threadId: '', data } as any);
    };

    emitBuild('native-git:build_status', { status: 'building' });

    // `bun run build` puts the workspace's node_modules/.bin on PATH, where
    // @napi-rs/cli installs `napi`; a bare `napi` is rarely on the user's PATH.
    const proc = Bun.spawn([process.execPath, 'run', 'build'], {
      cwd: NATIVE_GIT_DIR,
      stdout: 'pipe',
      stderr: 'pipe',
      env: buildChildEnv({ FORCE_COLOR: '1' }),
    });

    const streamReader = async (stream: ReadableStream<Uint8Array>, channel: string) => {
      const reader = stream.getReader();
      const decoder = new TextDecoder();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          emitBuild('native-git:build_output', {
            text: decoder.decode(value, { stream: true }),
            channel,
          });
        }
      } catch {
        // stream closed
      }
    };

    void streamReader(proc.stdout, 'stdout');
    void streamReader(proc.stderr, 'stderr');

    void proc.exited.then((exitCode) => {
      nativeGitBuildInProgress = false;
      emitBuild('native-git:build_status', {
        status: exitCode === 0 ? 'completed' : 'failed',
        exitCode,
      });
    });

    return c.json({ status: 'started' });
  });
}

function registerBootstrapRoute(app: Hono<HonoEnv>): void {
  app.get('/api/bootstrap', (c) => {
    c.header('Cache-Control', 'no-store, no-cache, must-revalidate');
    c.header('Pragma', 'no-cache');
    // When the runtime serves the client directly (standalone all-in-one),
    // the Claude CLI is co-located on this machine, so onboarding's Claude
    // check is meaningful and runs against this runtime's real detection.
    // The central server reports `mode: 'team'` instead (see packages/server).
    return c.json({ mode: 'standalone' });
  });
}
