import type { DesktopAvailability } from '@funny/shared';
import { errorMessage } from '@funny/shared/errors';
import { DYNAMIC_MODEL_PROVIDER_IDS } from '@funny/shared/provider-manifests';
import type { ProjectRunnerSettingsResponse, RunnerInfo } from '@funny/shared/runner-protocol';

import {
  infraApi,
  type InfraConnection,
  type ProjectSandboxSettings,
  type SandboxProviderInfo,
} from '@/lib/api/infra';
import { projectRunnersApi } from '@/lib/api/project-runners';
import { sandboxesApi, type ThreadSandboxSummary } from '@/lib/api/sandboxes';
import {
  systemApi,
  type AcpModelEntry,
  type AcpModelsUnavailableReason,
  type AdvertisedProvider,
} from '@/lib/api/system';
import { createClientLogger } from '@/lib/client-logger';

import type { DataLayer } from '../data-layer';
import { unwrapResult, type QueryStatusView } from '../query-client';
import { getDataLayer } from '../runtime';

/**
 * Request-shaped data the user's runner advertises, as shared `QueryClient`
 * queries (no collection: none of it has per-row writes). React reads it
 * through `hooks.ts`; this module owns keys, fetchers and writes.
 */

const log = createClientLogger('runner-queries');

function warnAndRethrow(what: string) {
  return (cause: unknown): never => {
    log.warn(`failed to load ${what}`, {
      error: errorMessage(cause),
    });
    throw cause;
  };
}

/** Refetch a query now, ignoring its freshness; failures stay in the query state. */
function refetch<Data>(
  layer: DataLayer,
  query: { queryKey: readonly unknown[]; queryFn: () => Data },
) {
  return layer.queryClient.fetchQuery({ ...query, staleTime: 0 }).then(
    () => undefined,
    () => undefined,
  );
}

// ── Runner providers (`GET /api/providers`) ─────────────────

export interface RunnerProviders {
  /** External providers installed on the runner (provider-manifest-loader §3). */
  providers: AdvertisedProvider[];
  /** Active built-in ACP providers (lean-core). null = unknown: don't filter the picker. */
  activeBuiltins: string[] | null;
  /** Active providers that can actually run (model-picker-availability). null = not advertised. */
  availableProviders: string[] | null;
  /** Claude models the runner's Claude Code is too old for. null/absent = unknown: don't filter. */
  unavailableModels?: { model: string; needs: string }[] | null;
  /** Whether the user has any connected runner ("no runner" vs "didn't advertise"). */
  hasRunner: boolean;
}

export const UNKNOWN_RUNNER_PROVIDERS: RunnerProviders = {
  providers: [],
  activeBuiltins: null,
  availableProviders: null,
  hasRunner: false,
};

export const runnerProvidersQuery = {
  queryKey: ['runner-providers'] as const,
  queryFn: (): Promise<RunnerProviders> =>
    unwrapResult(systemApi.getProviders()).catch(warnAndRethrow('runner providers')),
};

/** Refetch now (after installing or removing a provider). */
export function refreshRunnerProviders(layer: DataLayer = getDataLayer()): Promise<void> {
  return refetch(layer, runnerProvidersQuery);
}

/** Reflect a built-in toggle at once, before the server's heartbeat-driven cache catches up. */
export function setActiveBuiltins(ids: string[], layer: DataLayer = getDataLayer()): void {
  layer.queryClient.setQueryData<RunnerProviders>(runnerProvidersQuery.queryKey, (prev) => ({
    ...(prev ?? UNKNOWN_RUNNER_PROVIDERS),
    activeBuiltins: ids,
  }));
}

// ── Desktop tools (`GET /api/desktop/availability`) ─────────

/** Whether the user's runner can offer `funny_desktop`; shown beside the Preferences switch. */
export const desktopAvailabilityQuery = {
  queryKey: ['desktop-availability'] as const,
  queryFn: (): Promise<DesktopAvailability> =>
    unwrapResult(systemApi.desktopAvailability()).catch(warnAndRethrow('desktop availability')),
  staleTime: 60_000,
};

/** While a sandbox does not answer (it sleeps or starts), ask again this often. */
const SANDBOX_DESKTOP_RETRY_MS = 15_000;

/** Whether a sandbox thread's machine has a desktop; fails while the machine does not answer. */
export const sandboxDesktopQuery = (threadId: string) => ({
  queryKey: ['desktop-availability', threadId] as const,
  queryFn: (): Promise<DesktopAvailability> =>
    unwrapResult(systemApi.desktopAvailability(threadId)),
  staleTime: 60_000,
  refetchInterval: (query: QueryStatusView) =>
    query.state.status === 'error' ? SANDBOX_DESKTOP_RETRY_MS : false,
});

// ── Sandbox connections (change thread-sandboxes) ───────────

export const sandboxConnectionsQuery = {
  queryKey: ['sandbox-connections'] as const,
  queryFn: (): Promise<InfraConnection[]> =>
    unwrapResult(infraApi.listInfraConnections())
      .then((r) => r.connections)
      .catch(warnAndRethrow('sandbox connections')),
};

/** Refetch now (Settings > Sandboxes, after adding or removing a connection). */
export function refreshSandboxConnections(layer: DataLayer = getDataLayer()): Promise<void> {
  // A removed connection takes the project sandboxes that used it along.
  void layer.queryClient.invalidateQueries({ queryKey: [PROJECT_SANDBOX_KEY] });
  return refetch(layer, sandboxConnectionsQuery);
}

/** The user's sandboxes, awake or asleep. Polled while shown: no event covers every change. */
export const sandboxesQuery = {
  queryKey: ['sandboxes'] as const,
  queryFn: (): Promise<ThreadSandboxSummary[]> =>
    unwrapResult(sandboxesApi.listSandboxes()).catch(warnAndRethrow('sandboxes')),
  staleTime: 0,
  refetchInterval: 15_000,
};

/** Registered sandbox providers with their sizes. */
export const sandboxProvidersQuery = {
  queryKey: ['sandbox-providers'] as const,
  queryFn: (): Promise<SandboxProviderInfo[]> =>
    unwrapResult(infraApi.listSandboxProviders())
      .then((r) => r.providers)
      .catch(warnAndRethrow('sandbox providers')),
};

// ── Project sandboxes (change project-sandboxes) ────────────

const PROJECT_SANDBOX_KEY = 'project-sandbox';

/** The current user's sandbox for a project; `null` when none is configured. */
export function projectSandboxQuery(projectId: string) {
  return {
    queryKey: [PROJECT_SANDBOX_KEY, projectId] as const,
    queryFn: (): Promise<ProjectSandboxSettings | null> =>
      unwrapResult(infraApi.getProjectSandbox(projectId))
        .then((r) => r.settings)
        .catch(warnAndRethrow('project sandbox')),
  };
}

/** Store a confirmed project sandbox (or its removal) as the query's value. */
export function setProjectSandbox(
  projectId: string,
  settings: ProjectSandboxSettings | null,
  layer: DataLayer = getDataLayer(),
): void {
  layer.queryClient.setQueryData(projectSandboxQuery(projectId).queryKey, settings);
}

// ── Project runner (change project-runner-binding) ──────────

const PROJECT_RUNNER_KEY = 'project-runner';
/** No event says that a runner went offline: ask again this often, only for a pinned project. */
const PINNED_RUNNER_POLL_MS = 60_000;

/** Which of the owner's runners serve a project; the server answers its owner only. */
export function projectRunnerQuery(projectId: string) {
  return {
    queryKey: [PROJECT_RUNNER_KEY, projectId] as const,
    queryFn: (): Promise<ProjectRunnerSettingsResponse> =>
      unwrapResult(projectRunnersApi.getProjectRunnerSettings(projectId)).catch(
        warnAndRethrow('project runner'),
      ),
    refetchInterval: (query: QueryStatusView) => {
      // SAFETY: the data of this query is what its queryFn answers, or undefined before it.
      const data = query.state.data as ProjectRunnerSettingsResponse | undefined;
      return data?.dedicatedRunnerId ? PINNED_RUNNER_POLL_MS : false;
    },
  };
}

/** Ask again: a project was pinned, or the user's general runner changed (it counts for every project). */
export function projectRunnersMayHaveChanged(layer: DataLayer = getDataLayer()): void {
  void layer.queryClient.invalidateQueries({ queryKey: [PROJECT_RUNNER_KEY] });
}

/**
 * The machine a project is pinned to, when it is not the one the user's other
 * work runs on; undefined for a project served by the general runner.
 */
export function externalRunnerOf(
  settings: ProjectRunnerSettingsResponse | undefined,
): RunnerInfo | undefined {
  const pinned = settings?.dedicatedRunnerId;
  if (!pinned || pinned === settings.generalRunnerId) return undefined;
  return settings.runners?.find((runner) => runner.runnerId === pinned);
}

// ── Dynamic ACP model catalogs (pi, cursor, opencode) ───────

/**
 * One provider's discovery state. A provider that cannot list its models
 * resolves to `error` instead of failing, so a missing CLI is cached for the
 * freshness period like a success and does not re-hit the runner on every
 * prompt mount.
 */
export interface ProviderModels {
  status: 'idle' | 'loading' | 'ready' | 'error';
  models: AcpModelEntry[];
  currentModelId: string | null;
  reason: AcpModelsUnavailableReason | null;
  message: string | null;
}

export const IDLE_MODELS: ProviderModels = {
  status: 'idle',
  models: [],
  currentModelId: null,
  reason: null,
  message: null,
};

// Logged here, once per request: every mounted prompt input reads the same
// cached answer, and a warning per reader was ten copies of one failure.
function modelsUnavailable(
  provider: string,
  reason: ProviderModels['reason'],
  message: ProviderModels['message'],
): ProviderModels {
  // A provider that is not installed, or installed but never signed in, is how
  // most runners are, on every page load: a milestone of nothing. Any other
  // failure is worth a warning.
  if (reason === 'spawn_failed') log.debug('acp provider not installed', { provider, message });
  else if (reason === 'auth_required') {
    log.debug('acp provider not signed in', { provider, message });
  } else log.warn('acp model discovery failed', { provider, reason, message });
  return { ...IDLE_MODELS, status: 'error', reason, message };
}

async function fetchProviderModels(provider: string): Promise<ProviderModels> {
  const result = await systemApi.getAcpModels(provider);
  if (result.isErr()) {
    const message = result.error.message ?? `Failed to fetch ${provider} models`;
    return modelsUnavailable(provider, 'agent_error', message);
  }
  const payload = result.value;
  if (!payload.ok) return modelsUnavailable(provider, payload.reason, payload.message);
  return {
    status: 'ready',
    models: payload.models,
    currentModelId: payload.currentModelId,
    reason: null,
    message: null,
  };
}

/** One query per dynamic provider, in `DYNAMIC_MODEL_PROVIDER_IDS` order. */
export const acpModelQueries = DYNAMIC_MODEL_PROVIDER_IDS.map((provider) => ({
  queryKey: ['acp-models', provider] as const,
  queryFn: () => fetchProviderModels(provider),
}));
