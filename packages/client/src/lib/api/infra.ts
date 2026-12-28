import type { SandboxState } from '@funny/shared/sandbox-machine';
import type { SandboxVariant } from '@funny/shared/sandbox-variant';

import { request } from './_core';

/** A sandbox size a provider offers. */
export interface SandboxSize {
  id: string;
  vcpu: number;
  memoryGb: number;
  default?: boolean;
}

/** A kind of machine a provider can run (openspec sandbox-variants). */
export interface SandboxVariantSupport {
  id: SandboxVariant;
  /** Sizes with less memory cannot run it. */
  minMemoryGb?: number;
}

export interface SandboxProviderInfo {
  id: string;
  displayName: string;
  capabilities: { sizes: SandboxSize[]; variants: SandboxVariantSupport[] };
}

/** A user's stored provider connection (the credential is never returned). */
export interface InfraConnection {
  id: string;
  provider: string;
  label: string;
  accountLabel: string | null;
  /** Machines it may run at once; null: as many as the provider accepts. */
  maxMachines: number | null;
  createdAt: string;
  lastValidatedAt: string | null;
}

/** Where a user's new threads run on a project. `sandbox` uses the connection/size. */
export type ThreadRuntimeMode = 'local' | 'worktree' | 'sandbox';

/** The user's thread runtime for one project (change project-runtime-settings). */
export interface ProjectSandboxSettings {
  projectId: string;
  connectionId: string;
  sizeId: string;
  variant: SandboxVariant;
  mode: ThreadRuntimeMode;
  /** The user's issue factory runs in this sandbox (else in worktrees), apart from `mode`. */
  factorySandbox: boolean;
  /** The user's sandboxes also copy their work to a public repository. */
  publicBackup: boolean;
  updatedAt: string;
}

export interface SaveProjectSandboxInput {
  mode: ThreadRuntimeMode;
  /** Required when mode is 'sandbox'; ignored (but preserved) for local/worktree. */
  connectionId?: string;
  sizeId?: string;
  /** Absent keeps the stored one (`base` for a new connection). */
  variant?: SandboxVariant;
  /** Run the factory in the sandbox; needs a connection. Absent keeps the stored choice. */
  factorySandbox?: boolean;
  /** Copy the work also to a public repository. Absent keeps the stored choice. */
  publicBackup?: boolean;
}

/** The shared sandbox machine's states (type-only: the machine itself stays server-side). */
export type ThreadSandboxState = SandboxState;

export interface ThreadSandboxInfo {
  threadId: string;
  provider: string;
  state: ThreadSandboxState;
  error: string | null;
  updatedAt: string;
}

/** Sandbox provider connections and thread sandboxes (change thread-sandboxes). */
export const infraApi = {
  listSandboxProviders: () => request<{ providers: SandboxProviderInfo[] }>('/infra/providers'),
  listInfraConnections: () => request<{ connections: InfraConnection[] }>('/infra/connections'),
  addInfraConnection: (data: { provider: string; label: string; credential: string }) =>
    request<InfraConnection>('/infra/connections', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateInfraConnection: (id: string, changes: { label?: string; maxMachines?: number | null }) =>
    request<InfraConnection>(`/infra/connections/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(changes),
    }),
  testInfraConnection: (id: string) =>
    request<unknown>(`/infra/connections/${id}/test`, { method: 'POST' }),
  deleteInfraConnection: (id: string) =>
    request<{ ok: boolean }>(`/infra/connections/${id}`, { method: 'DELETE' }),
  getProjectSandbox: (projectId: string) =>
    request<{ settings: ProjectSandboxSettings | null }>(`/infra/projects/${projectId}/sandbox`),
  saveProjectSandbox: (projectId: string, data: SaveProjectSandboxInput) =>
    request<{ settings: ProjectSandboxSettings }>(`/infra/projects/${projectId}/sandbox`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  clearProjectSandbox: (projectId: string) =>
    request<{ ok: boolean }>(`/infra/projects/${projectId}/sandbox`, { method: 'DELETE' }),
  getThreadSandbox: (threadId: string) =>
    request<ThreadSandboxInfo>(`/infra/threads/${threadId}/sandbox`),
};
