/**
 * The launch plan of an agent (openspec `agent-launch-plan`): from what the
 * start already loaded, everything the orchestrator gets. Pure: no I/O, no
 * clock, no `process.env`, so the rules it holds are tested as tables.
 *
 * The rule that matters most is the order of the environment layers, each
 * over the ones before it:
 *
 *   worktree-ports → project-secrets → funny → agent-profile → factory-git (appended) → read-only
 *
 * A project secret never replaces a variable funny or the agent profile sets
 * (`composeAgentEnv`), the factory's `GIT_CONFIG_*` entries are added after
 * the ones already there, and nothing undoes what a read-only start sets.
 */
import { createHash } from 'node:crypto';

import type { ApprovedCall, StartAgentOptions } from '@funny/core/agents';
import { appendGitConfigEnv } from '@funny/core/git';
import { portVariables, type PortAllocation } from '@funny/core/ports';
import type { AgentModel, AgentProvider, PermissionMode } from '@funny/shared';
import type { SecretValue } from '@funny/shared/project-secrets';
import type { ToolPolicyId } from '@funny/shared/tool-policy';
import type { Result } from 'neverthrow';

import type { RuntimeThreadRecord } from '../server-interfaces.js';
import {
  canDoGitOps,
  hasLazyCwd,
  isPulseThread,
  isReadOnlyThread,
  offersCommandTools,
  resolveThreadCwd,
  stageNetworkOf,
  toolPolicyIdOf,
  type ThreadContextError,
} from '../thread-context.js';
import type { ActiveAgentProfile } from './agent-profile.js';
import type { AgentTooling } from './agent-tooling.js';
import { composeAgentEnv } from './project-secrets.js';
import type { ReadOnlyStart } from './read-only-fetch.js';
import type { SecretFileEntry } from './secret-files.js';
import { buildSystemPrefix, projectInstructionsBlock } from './system-prefix.js';

/** The project fields a start reads (undefined or null for a scratch thread). */
export interface LaunchProject {
  path: string;
  fastMode?: boolean | null;
  redirectChecks?: boolean | null;
  followUpMode?: string | null;
}

// ── Workspace ──────────────────────────────────────────────────────

/** Where the agent runs, and what gets the directory ready before it starts. */
export interface WorkspacePlan {
  cwd: string;
  /** A worktree whose directory is not the project's: copy the project's agent assets from here. */
  syncAssetsFrom?: string;
  /** A scratch thread: create its directory. */
  ensureLazyCwd: boolean;
  /** Capture the rewind checkpoint and the changed-files baseline (threads with git). */
  gitSnapshots: boolean;
}

/** The working directory and its preparation, or why there is no directory to run in. */
export function planWorkspace(
  thread: RuntimeThreadRecord,
  project: LaunchProject | null | undefined,
): Result<WorkspacePlan, ThreadContextError> {
  return resolveThreadCwd(thread, project ? { path: project.path } : null).map((cwd) => ({
    cwd,
    syncAssetsFrom:
      thread.mode === 'worktree' && project?.path && cwd !== project.path
        ? project.path
        : undefined,
    ensureLazyCwd: hasLazyCwd(thread),
    gitSnapshots: canDoGitOps(thread),
  }));
}

// ── Launch ─────────────────────────────────────────────────────────

/** The caller's start arguments the plan forwards. */
export interface LaunchRequest {
  threadId: string;
  model: AgentModel;
  permissionMode: PermissionMode;
  provider: AgentProvider;
  images?: any[];
  allowedTools?: string[];
  /** The call the owner just approved: it runs once, and only it. */
  approvedCall?: ApprovedCall;
  /** Cut the live turn even when its process could take the prompt. */
  replaceLive?: boolean;
  /** The thread's tool policy, enforced per call by the provider's pre-tool hook. */
  toolPolicy?: ToolPolicyId;
  effort?: string;
  steer?: boolean;
}

/** The session the start resumes (or not), after context recovery. */
export interface LaunchSessionInput {
  /** The prompt after context recovery, without the project instructions. */
  prompt: string;
  sessionId?: string;
  resumePrefix?: string;
  projectSystemPrompt?: string | null;
  /**
   * Images of an interrupted request the recovered history only names. They go
   * before the request's own images.
   */
  recoveredImages?: any[];
}

/** Everything the start loaded before it plans the launch. */
export interface LaunchInputs {
  request: LaunchRequest;
  thread: RuntimeThreadRecord | undefined;
  project: LaunchProject | null | undefined;
  cwd: string;
  session: LaunchSessionInput;
  /** The per-user previewable assets directory, announced in the system prefix. */
  assetsDir?: string;
  profile: ActiveAgentProfile;
  tooling: AgentTooling;
  secrets: readonly SecretValue[];
  /** The thread's live secret files (agent-secret-requests), listed in the system prefix. */
  secretFiles?: readonly SecretFileEntry[];
  /** The paths a sparse worktree leaves off disk, named in the system prefix. */
  sparseExcluded?: readonly string[];
  /** The ports of the thread's worktree: its lowest environment layer, named in the system prefix. */
  worktreePorts?: readonly PortAllocation[];
  /** What `buildAgentEnv` computed (undefined without a user or values). */
  baseEnv: Record<string, string> | undefined;
  /** The factory's `GIT_CONFIG_*` variables, loaded only when `receivesFactoryGit`. */
  factoryGit: Record<string, string> | null;
  /** The runner's own `GIT_CONFIG_COUNT`, which the agent inherits. */
  inheritedGitConfigCount: string | undefined;
  readOnly: ReadOnlyStart | null;
}

export type EnvLayerName =
  | 'worktree-ports'
  | 'project-secrets'
  | 'funny'
  | 'agent-profile'
  | 'factory-git'
  | 'read-only';

/** The orchestrator's options, but for the two callbacks the caller builds from `permissions`. */
export type PlannedStartOptions = Omit<
  StartAgentOptions,
  'permissionRuleLookup' | 'bypassExecutor'
>;

export interface LaunchPlan {
  /** The environment layers present, in the order they are applied. */
  envLayers: readonly EnvLayerName[];
  options: PlannedStartOptions;
  /** Inputs of the permission callbacks: the saved-rule lookup (null without a user) and the bypass cwd. */
  permissions: {
    ruleLookup: { userId: string; projectPath: string } | null;
    bypassCwd: string;
  };
  /** The agent profile to record on the thread (nulls when none applies). */
  profileRecord: {
    agentProfileId: string | null;
    agentProfileName: string | null;
    agentProfileProvider: string | null;
  };
}

/** The prompt, session and system prefix the agent gets. */
export interface PlannedSession {
  prompt: string;
  sessionId?: string;
  systemPrefix?: string;
}

/** The environment layers present, in order, and the environment they compose (undefined: keep the inherited one). */
export interface PlannedEnv {
  layers: EnvLayerName[];
  env: Record<string, string> | undefined;
}

/** The prompt and system prefix the agent gets. */
export function planSession(
  inputs: Pick<
    LaunchInputs,
    | 'session'
    | 'thread'
    | 'assetsDir'
    | 'secrets'
    | 'secretFiles'
    | 'sparseExcluded'
    | 'worktreePorts'
  >,
): PlannedSession {
  const { session, thread, assetsDir, secrets, secretFiles, sparseExcluded } = inputs;
  // The project instructions go in the first prompt only; a resumed session already has them.
  const prompt =
    session.projectSystemPrompt && !session.sessionId
      ? `${projectInstructionsBlock(session.projectSystemPrompt)}\n\n${session.prompt}`
      : session.prompt;
  const systemPrefix = buildSystemPrefix({
    projectSystemPrompt: session.projectSystemPrompt,
    assetsDir,
    resumePrefix: session.resumePrefix,
    // The same list `composeAgentEnv` puts in the environment, so the prompt
    // never names a variable the agent lacks.
    secrets,
    secretFiles,
    toolPolicy: toolPolicyIdOf(thread),
    isPulse: isPulseThread(thread),
    sparseExcluded,
    worktreePorts: inputs.worktreePorts,
    network: thread && isReadOnlyThread(thread) ? undefined : stageNetworkOf(thread),
  });
  return { prompt, sessionId: session.sessionId, systemPrefix };
}

/** The agent's environment, layer by layer (see the module comment). */
export function planEnv(
  inputs: Pick<
    LaunchInputs,
    | 'worktreePorts'
    | 'secrets'
    | 'baseEnv'
    | 'profile'
    | 'factoryGit'
    | 'inheritedGitConfigCount'
    | 'readOnly'
  >,
): PlannedEnv {
  const layers: EnvLayerName[] = [];
  if (inputs.secrets.length > 0) layers.push('project-secrets');
  if (inputs.baseEnv) layers.push('funny');
  let env = composeAgentEnv(inputs.secrets, inputs.baseEnv);
  const ports = portVariables(inputs.worktreePorts ?? []);
  if (Object.keys(ports).length > 0) {
    layers.unshift('worktree-ports');
    env = { ...ports, ...env };
  }

  if (inputs.profile.profile) {
    layers.push('agent-profile');
    env = { ...env, ...inputs.profile.env };
  }
  if (inputs.factoryGit) {
    layers.push('factory-git');
    env = appendGitConfigEnv(env, inputs.factoryGit, inputs.inheritedGitConfigCount);
  }
  const readOnlyEnv = inputs.readOnly?.env ?? {};
  if (Object.keys(readOnlyEnv).length > 0) {
    layers.push('read-only');
    env = { ...env, ...readOnlyEnv };
  }
  return { layers, env };
}

/** The project's run flags; scratch threads (no project) get the defaults. */
function projectRunFlags(project: LaunchProject | null | undefined, checksTool: boolean) {
  return {
    fastMode: project?.fastMode ?? false,
    // On unless the project turned it off, or the thread has no tool to send them to.
    redirectChecks: checksTool && (project?.redirectChecks ?? true),
    steerable: project?.followUpMode === 'steer',
  };
}

/** Everything the orchestrator gets for this start, from what the start loaded. */
/**
 * A digest of the secrets a start delivers (names, values, descriptions) and
 * of the secret files it lists (ids, names), or undefined for none. The
 * orchestrator reuses a live agent process only while it matches: that process
 * keeps the environment and the `[PROJECT SECRETS]` and `[SECRET FILES]`
 * blocks it was spawned with, so a secret saved since must respawn it. A digest,
 * so no value is kept in the orchestrator's snapshot.
 */
export function secretsKeyOf(
  secrets: readonly SecretValue[],
  secretFiles: readonly SecretFileEntry[] = [],
): string | undefined {
  if (secrets.length === 0 && secretFiles.length === 0) return undefined;
  const entries = [...secrets]
    .map(({ name, value, description }) => [name, value, description ?? ''])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  // The `[SECRET FILES]` block too: a file answered since must respawn the process.
  const files = secretFiles.map((file) => [file.requestId, file.name ?? '']).sort();
  return createHash('sha256')
    .update(JSON.stringify(files.length > 0 ? [entries, files] : entries))
    .digest('hex');
}

/** The images the start sends: the recovered ones, then the request's own. */
function launchImages(recovered: any[] | undefined, own: any[] | undefined): any[] | undefined {
  if (!recovered?.length) return own;
  return [...recovered, ...(own ?? [])];
}

export function planLaunch(inputs: LaunchInputs): LaunchPlan {
  const { request, thread, cwd, tooling, profile } = inputs;
  const { layers, env } = planEnv(inputs);
  const network = stageNetworkOf(thread);
  const session = planSession(inputs);
  const userId = thread?.userId;
  return {
    envLayers: layers,
    options: {
      threadId: request.threadId,
      prompt: session.prompt,
      cwd,
      model: request.model,
      permissionMode: request.permissionMode,
      images: launchImages(inputs.session.recoveredImages, request.images),
      disallowedTools: tooling.disallowedTools,
      allowedTools: request.allowedTools,
      approvedCall: request.approvedCall,
      replaceLive: request.replaceLive,
      toolPolicy: request.toolPolicy,
      provider: request.provider,
      sessionId: session.sessionId,
      systemPrefix: session.systemPrefix,
      mcpServers: tooling.mcpServers,
      env,
      secretsKey: secretsKeyOf(inputs.secrets, inputs.secretFiles),
      effort: request.effort,
      ...projectRunFlags(inputs.project, offersCommandTools(thread)),
      ...inputs.readOnly?.options,
      networkPolicy: inputs.readOnly ? undefined : network,
      steer: !!request.steer,
    },
    permissions: {
      ruleLookup: userId ? { userId, projectPath: thread?.worktreePath ?? cwd } : null,
      bypassCwd: cwd,
    },
    profileRecord: {
      agentProfileId: profile.profile?.id ?? null,
      agentProfileName: profile.profile?.name ?? null,
      agentProfileProvider: profile.profile?.provider ?? null,
    },
  };
}
