import type {
  DesktopAvailability,
  DesktopStreamSource,
  DesktopStreamState,
  ExternalClaudeSession,
  ExternalClaudeTranscript,
  StreamQuality,
  Thread,
} from '@funny/shared';
import type {
  AccountProvider,
  ProviderAccount,
  SignInAttempt,
} from '@funny/shared/provider-account';
import type { AdvertisedProvider } from '@funny/shared/runner-protocol';

import { request, requestForThread, requestInThread } from './_core';

/** Which account of a provider: a Claude profile's, and on which runner. */
export interface AccountRoute {
  profileId?: string;
  projectId?: string | null;
}

function accountPath(provider: AccountProvider, action: string, target: AccountRoute): string {
  const query = new URLSearchParams();
  if (target.profileId) query.set('profileId', target.profileId);
  if (target.projectId) query.set('projectId', target.projectId);
  const search = query.size > 0 ? `?${query}` : '';
  return `/system/providers/${provider}/account${action}${search}`;
}

export type { AdvertisedProvider };

/** One contiguous run of same-commit lines from `GET /files/blame`. */
export interface BlameHunk {
  /** First line of the hunk, 1-based. */
  startLine: number;
  lineCount: number;
  commitHash: string;
  shortHash: string;
  author: string;
  authoredAt: number;
  summary: string;
}

export interface BlameResponse {
  hunks: BlameHunk[];
  /** Line count of the HEAD version; working-tree lines past it are uncommitted. */
  blamedLineCount: number;
}

export interface FileHistoryEntry {
  hash: string;
  shortHash: string;
  author: string;
  authorEmail: string;
  authoredAt: number;
  message: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'copied';
  path: string;
  previousPath: string | null;
}

/** A model advertised by a dynamic-catalog ACP provider (pi / cursor / opencode). */
export interface AcpModelEntry {
  modelId: string;
  name: string;
}

export type AcpModelsUnavailableReason =
  | 'spawn_failed'
  | 'sdk_missing'
  | 'auth_required'
  | 'agent_error'
  | 'no_models'
  | 'timeout';

type AcpModelsResponse =
  | {
      ok: true;
      models: AcpModelEntry[];
      currentModelId: string | null;
      discoveredAt: number;
    }
  | {
      ok: false;
      reason: AcpModelsUnavailableReason;
      message: string | null;
      discoveredAt: number;
    };

interface OpenCodeModelEntry {
  modelId: string;
  name: string;
}

type OpenCodeModelsResponse =
  | {
      ok: true;
      models: OpenCodeModelEntry[];
      currentModelId: string | null;
      discoveredAt: number;
    }
  | {
      ok: false;
      reason:
        | 'spawn_failed'
        | 'sdk_missing'
        | 'auth_required'
        | 'agent_error'
        | 'no_models'
        | 'timeout';
      message: string | null;
      discoveredAt: number;
    };

export type { ExternalClaudeSession, ExternalClaudeTranscript } from '@funny/shared';

export interface ProviderSetupStatus {
  auth: 'connected' | 'required' | 'unknown' | 'configured';
  loginCommand?: string;
  loginShell?: string;
  provider: string;
  state: 'manual' | 'missing' | 'bundled' | 'installing' | 'installed' | 'failed';
  installable: boolean;
  login: string | null;
  error?: string;
  /** Claude only: the Claude Code executable the runner uses. */
  path?: string;
  version?: string | null;
  source?: 'env' | 'beside-executable' | 'user' | 'funny';
  /** Claude only: the executable is older than funny supports, or funny passed over the user's own. */
  warning?: string;
  /** Claude only: models this executable is too old for, with the version each needs. */
  droppedModels?: { model: string; needs: string }[];
  /** Claude only: installing funny's own copy would replace an executable that is too old. */
  updateOffered?: boolean;
}

export const systemApi = {
  /**
   * Whether the user's runner can give agents the desktop tools (Preferences
   * switch), or, with a sandbox thread, whether that sandbox has a desktop.
   */
  desktopAvailability: (sandboxThreadId?: string) =>
    requestForThread<DesktopAvailability>(sandboxThreadId, '/desktop/availability'),

  /** The user's threads whose agent used the desktop (the sidebar's desktop marks). */
  desktopThreads: () => request<{ threadIds: string[] }>('/desktop/threads'),

  /**
   * Start (and renew) or stop the live stream of the user's screen, or of one
   * window (`source: 'window'`; `pick` asks the user for the window again),
   * for the Desktop panel. With `threadId`, a sandbox thread: that sandbox's
   * screen. It is named here, not taken from the open thread: the stop that
   * follows a change of thread is about the one that was left.
   */
  desktopStream: (
    action: 'start' | 'stop',
    options: {
      video?: boolean;
      quality?: StreamQuality;
      source?: DesktopStreamSource;
      pick?: boolean;
      app?: string;
      threadId?: string;
    } = {},
  ) =>
    requestForThread<{ state: DesktopStreamState; reason?: string }>(
      options.threadId,
      '/desktop/stream',
      {
        method: 'POST',
        body: JSON.stringify(action === 'start' ? { action, ...options } : { action }),
      },
    ),

  providerSetupStatus: (provider: string, projectId?: string | null) =>
    request<ProviderSetupStatus>(
      `/system/providers/${encodeURIComponent(provider)}/setup${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`,
    ),
  installProviderTool: (provider: string, projectId?: string | null) =>
    request<ProviderSetupStatus>(
      `/system/providers/${encodeURIComponent(provider)}/setup${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`,
      { method: 'POST' },
    ),

  // Claude, Codex and Grok accounts on the runner (openspec provider-account-login).
  // `projectId` routes to that project's runner, else the user's default one.
  providerAccount: (provider: AccountProvider, target: AccountRoute = {}) =>
    request<ProviderAccount>(accountPath(provider, '', target)),
  signOutProvider: (provider: AccountProvider, target: AccountRoute = {}) =>
    request<ProviderAccount>(accountPath(provider, '/sign-out', { projectId: target.projectId }), {
      method: 'POST',
      body: JSON.stringify({ profileId: target.profileId }),
    }),
  startProviderSignIn: (provider: AccountProvider, target: AccountRoute = {}) =>
    request<SignInAttempt>(accountPath(provider, '/sign-in', { projectId: target.projectId }), {
      method: 'POST',
      body: JSON.stringify({ profileId: target.profileId }),
    }),
  providerSignIn: (provider: AccountProvider, target: AccountRoute = {}) =>
    request<{ attempt: SignInAttempt | null }>(accountPath(provider, '/sign-in', target)),
  submitProviderSignInCode: (provider: AccountProvider, code: string, target: AccountRoute = {}) =>
    request<SignInAttempt>(
      accountPath(provider, '/sign-in/code', { projectId: target.projectId }),
      { method: 'POST', body: JSON.stringify({ profileId: target.profileId, code }) },
    ),
  cancelProviderSignIn: (provider: AccountProvider, target: AccountRoute = {}) =>
    request<{ ok: boolean }>(accountPath(provider, '/sign-in', target), { method: 'DELETE' }),

  // Deployment mode — 'team' when served by the central server (no co-located
  // Claude CLI; runner-only onboarding steps are skipped), 'standalone' when
  // served directly by an all-in-one runtime.
  bootstrap: () => request<{ mode: 'team' | 'standalone' }>('/bootstrap'),

  // Setup
  setupStatus: () =>
    request<{
      claudeCli: {
        available: boolean;
        path: string | null;
        error: string | null;
        version: string | null;
      };
      nativeGit: {
        loaded: boolean;
        disabled: boolean;
        rustAvailable: boolean;
        rustVersion: string | null;
        platform: string;
        canBuild: boolean;
      };
    }>('/setup/status'),

  // System
  getAvailableShells: () =>
    request<{
      shells: Array<{ id: string; label: string; path: string }>;
    }>('/system/shells'),
  listExternalClaudeSessions: (opts: { projectId?: string | null } = {}) => {
    const qs = opts.projectId ? `?projectId=${encodeURIComponent(opts.projectId)}` : '';
    return request<{
      sessions: ExternalClaudeSession[];
      syncedThreadIds?: string[];
    }>(`/system/claude-code/external-sessions${qs}`);
  },
  getExternalClaudeTranscript: (sessionId: string) =>
    request<{ transcript: ExternalClaudeTranscript }>(
      `/system/claude-code/external-sessions/${encodeURIComponent(sessionId)}`,
    ),
  importExternalClaudeSession: (sessionId: string, body: { projectId?: string | null } = {}) =>
    // The runner answers with the imported thread row; callers refetch the thread instead of reading it.
    request<{ imported: boolean; thread: Pick<Thread, 'id'> }>(
      `/system/claude-code/external-sessions/${encodeURIComponent(sessionId)}/import`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  dismissExternalClaudeSession: (sessionId: string) =>
    request<{ ok: boolean }>(
      `/system/claude-code/external-sessions/${encodeURIComponent(sessionId)}/dismiss`,
      { method: 'POST' },
    ),
  buildNativeGit: () => request<{ status: string }>('/system/build-native-git', { method: 'POST' }),

  // Dynamic ACP model catalog — one endpoint serves every provider whose
  // manifest declares `models.kind: 'dynamic'` (pi / cursor / opencode). The
  // runner spawns the provider's ACP CLI to read what it advertises.
  // Runner-installed (external) providers advertised by the user's runner
  // (provider-manifest-loader §3). The client merges these into the model picker.
  getProviders: () =>
    request<{
      providers: AdvertisedProvider[];
      activeBuiltins: string[] | null;
      availableProviders: string[] | null;
      unavailableModels?: { model: string; needs: string }[] | null;
      hasRunner: boolean;
    }>('/providers'),

  // Install / remove a provider extension ON THE USER'S RUNNER (provider-install-ui).
  // Proxied by the server's /api/* tunnel to the runner. The install response
  // discloses the binary the provider will launch.
  installProvider: (body: { git?: string; path?: string; ref?: string; subdir?: string }) =>
    request<{
      ok: boolean;
      provider: {
        id: string;
        label: string;
        dirName: string;
        spawn: { command: string; args: string[] };
      };
    }>('/system/providers/install', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  removeProvider: (id: string) =>
    request<{ ok: boolean; id: string }>('/system/providers/remove', {
      method: 'POST',
      body: JSON.stringify({ id }),
    }),

  // Enable / disable a built-in ACP provider live on the runner (lean-core §4).
  // Session-scoped — FUNNY_PROVIDERS is the persisted source of truth.
  setBuiltinEnabled: (id: string, enabled: boolean) =>
    request<{ ok: boolean; id: string; active: string[] }>(
      `/system/providers/${enabled ? 'enable' : 'disable'}-builtin`,
      { method: 'POST', body: JSON.stringify({ id }) },
    ),

  getAcpModels: (provider: string, refresh = false) =>
    request<AcpModelsResponse>(`/system/${provider}/models${refresh ? '?refresh=1' : ''}`),

  // opencode dynamic model catalog (spawns opencode acp on the runner).
  getOpenCodeModels: (refresh = false) =>
    request<OpenCodeModelsResponse>(`/system/opencode/models${refresh ? '?refresh=1' : ''}`),

  // Files (internal editor)
  readFile: (path: string) =>
    requestInThread<{ content: string }>(`/files/read?path=${encodeURIComponent(path)}`),
  getFileBlame: (path: string) =>
    requestInThread<BlameResponse>(`/files/blame?path=${encodeURIComponent(path)}`),
  getFileHistory: (path: string) =>
    requestInThread<FileHistoryEntry[]>(`/files/history?path=${encodeURIComponent(path)}`),
  writeFile: (path: string, content: string) =>
    requestInThread<{ ok: boolean }>('/files/write', {
      method: 'POST',
      body: JSON.stringify({ path, content }),
    }),
};
