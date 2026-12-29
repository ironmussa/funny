import type { DesktopAvailability, Project } from '@funny/shared';
import { DYNAMIC_MODEL_PROVIDER_IDS } from '@funny/shared/provider-manifests';
import type { RunnerInfo } from '@funny/shared/runner-protocol';
import { useMemo } from 'react';

import type { InfraConnection, ProjectSandboxSettings, SandboxProviderInfo } from '@/lib/api/infra';
import type { ThreadSandboxSummary } from '@/lib/api/sandboxes';

import { useDataQueries, useDataQuery } from '../hooks';
import {
  acpModelQueries,
  desktopAvailabilityQuery,
  externalRunnerOf,
  IDLE_MODELS,
  projectRunnerQuery,
  projectSandboxQuery,
  runnerProvidersQuery,
  sandboxConnectionsQuery,
  sandboxDesktopQuery,
  sandboxesQuery,
  sandboxProvidersQuery,
  UNKNOWN_RUNNER_PROVIDERS,
  type ProviderModels,
  type RunnerProviders,
} from './queries';

/** React reads of the runner queries (`queries.ts`). Each fetches on mount when stale. */

const NO_CONNECTIONS: InfraConnection[] = [];
const NO_PROVIDERS: SandboxProviderInfo[] = [];
const LOADING_MODELS: ProviderModels = { ...IDLE_MODELS, status: 'loading' };

/** The runner's providers; unknown until loaded, so the picker does not gate. */
export function useRunnerProviders(): RunnerProviders {
  const { data } = useDataQuery(runnerProvidersQuery);
  return data ?? UNKNOWN_RUNNER_PROVIDERS;
}

/** What `useDesktopAvailability` returns. */
interface DesktopAvailabilityRead {
  availability: DesktopAvailability | undefined;
  loading: boolean;
  failed: boolean;
}

/** Whether the user's runner can give agents the desktop tools. */
export function useDesktopAvailability(): DesktopAvailabilityRead {
  const { data, isFetching, isError } = useDataQuery(desktopAvailabilityQuery);
  return { availability: data, loading: isFetching, failed: isError };
}

/** The desktop of a thread's sandbox: `none` for a machine without one, `unreachable` while it does not answer. */
export type SandboxDesktop = 'loading' | 'available' | 'captures' | 'none' | 'unreachable';

/** Whether this sandbox thread has a desktop to show; asks nothing without a thread. */
export function useSandboxDesktop(threadId: string | null): SandboxDesktop {
  const { data, isError } = useDataQuery({
    ...sandboxDesktopQuery(threadId ?? ''),
    enabled: threadId !== null,
  });
  if (isError) return 'unreachable';
  if (!data) return 'loading';
  if (!data.available) return 'none';
  return data.liveView === false ? 'captures' : 'available';
}

/** What `useSandboxConnections` returns. */
interface SandboxConnectionsRead {
  connections: InfraConnection[];
  loading: boolean;
}

/**
 * The user's sandbox provider connections. With `enabled: false` the cached
 * list is returned without requesting it.
 */
export function useSandboxConnections(options: { enabled?: boolean } = {}): SandboxConnectionsRead {
  const { data, isFetching } = useDataQuery({ ...sandboxConnectionsQuery, ...options });
  return { connections: data ?? NO_CONNECTIONS, loading: isFetching };
}

/** What `useSandboxes` returns; `sandboxes` is undefined until a first load succeeds. */
interface SandboxesRead {
  sandboxes: ThreadSandboxSummary[] | undefined;
  failed: boolean;
}

/** The user's sandboxes that exist at a provider, awake or asleep. */
export function useSandboxes(): SandboxesRead {
  const { data, isError } = useDataQuery(sandboxesQuery);
  return { sandboxes: data, failed: isError };
}

/** Registered sandbox providers with their sizes. */
export function useSandboxProviders(): SandboxProviderInfo[] {
  const { data } = useDataQuery(sandboxProvidersQuery);
  return data ?? NO_PROVIDERS;
}

interface ProjectSandbox {
  settings: ProjectSandboxSettings;
  /** The configured connection; missing while connections load. */
  connection: InfraConnection | undefined;
}

/** What `useProjectSandbox` returns. */
interface ProjectSandboxRead {
  sandbox: ProjectSandbox | null;
  loading: boolean;
}

/**
 * The current user's sandbox for a project (change project-sandboxes), with
 * its connection. `null` when none is configured or there is no project.
 */
export function useProjectSandbox(projectId: string | null | undefined): ProjectSandboxRead {
  const query = projectSandboxQuery(projectId ?? '');
  const { data, isFetching } = useDataQuery({ ...query, enabled: !!projectId });
  // Always enabled: the observer is shared per key, so readers must agree on options.
  const { connections } = useSandboxConnections();
  const sandbox = useMemo(
    () =>
      projectId && data
        ? { settings: data, connection: connections.find((c) => c.id === data.connectionId) }
        : null,
    [projectId, data, connections],
  );
  return { sandbox, loading: isFetching };
}

/**
 * The caller's local/worktree thread mode for a project (change
 * project-runtime-settings). Derived from their runtime row; `local` when the
 * row is absent or set to sandbox (sandbox is a separate composer axis).
 */
export function useProjectThreadMode(projectId: string | null | undefined): 'local' | 'worktree' {
  const { sandbox } = useProjectSandbox(projectId);
  return sandbox?.settings.mode === 'worktree' ? 'worktree' : 'local';
}

/**
 * The machine the user's project is pinned to, when it is another one than
 * their general runner's. Undefined while loading and for a project of someone
 * else, whose runners the server does not tell.
 */
export function useProjectExternalRunner(project: Project | undefined): RunnerInfo | undefined {
  const { data } = useDataQuery({
    ...projectRunnerQuery(project?.id ?? ''),
    enabled: !!project && !project.isTeamProject,
  });
  return externalRunnerOf(data);
}

/** Discovery state of every dynamic ACP provider, keyed by provider id. */
export function useAcpModels(): Record<string, ProviderModels> {
  const results = useDataQueries(acpModelQueries);
  return useMemo(() => {
    const byProvider: Record<string, ProviderModels> = {};
    DYNAMIC_MODEL_PROVIDER_IDS.forEach((provider, i) => {
      const result = results[i];
      byProvider[provider] = result?.data ?? (result?.isFetching ? LOADING_MODELS : IDLE_MODELS);
    });
    return byProvider;
  }, [results]);
}
