/**
 * What an agent start loads before its launch is planned (openspec
 * `agent-launch-plan`, D6): the agent profile and tooling first, then (after
 * the running status and the run span) the environment's sources. The
 * lifecycle manager takes the loader as a dependency, so its tests give it
 * fixed inputs instead of stubbing every module behind it.
 */
import { readWorktreePorts, type PortAllocation } from '@funny/core/ports';
import type { AgentProvider, PermissionMode } from '@funny/shared';
import type { SecretValue } from '@funny/shared/project-secrets';

import { grantArtifactCommand } from '../agent-artifact-command.js';
import { grantCodeTourCommand } from '../agent-code-tour-command.js';
import { prepareAgentGithub } from '../sandbox-github-auth.js';
import type { RuntimeThreadRecord } from '../server-interfaces.js';
import { canUseArtifactCommand, receivesProjectSecrets } from '../thread-context.js';
import {
  effectiveToolLists,
  type StartTools,
  type StartToolsInput,
  type ToolOverride,
} from '../tool-policy.js';
import { buildAgentEnv } from './agent-env.js';
import { resolveActiveAgentProfile, type ActiveAgentProfile } from './agent-profile.js';
import { resolveAgentTooling, type AgentTooling } from './agent-tooling.js';
import { loadFactoryGitConfig, receivesFactoryGit } from './factory-git.js';
import type { AgentMcpServers } from './load-mcp-servers.js';
import { loadProjectSecrets } from './project-secrets.js';
import { prepareReadOnlyStart, type ReadOnlyStart } from './read-only-fetch.js';
import { takeSecretFiles, type SecretFileEntry } from './secret-files.js';
import { readSparseExcludedPaths } from './sparse-checkout.js';

export interface LaunchToolingRequest {
  threadId: string;
  thread: RuntimeThreadRecord | undefined;
  /** Undefined for scratch threads: there is no project MCP context. */
  projectPath: string | undefined;
  provider: AgentProvider;
  permissionMode?: PermissionMode;
  mcpServers?: AgentMcpServers;
  /** A trusted creator's lists for this start, on top of the thread's tool policy. */
  override?: ToolOverride;
  cwd: string;
}

export interface LaunchTooling {
  profile: ActiveAgentProfile;
  tooling: AgentTooling;
  /** The thread's policy and the lists this start runs with (openspec `agent-tool-policy`). */
  tools: StartTools;
}

export interface LaunchEnvironmentRequest {
  threadId: string;
  thread: RuntimeThreadRecord | undefined;
  cwd: string;
  provider: AgentProvider;
  assetsDir?: string;
}

export interface LaunchEnvironment {
  readOnly: ReadOnlyStart | null;
  secrets: SecretValue[];
  /**
   * Values of answered `file` secret requests written for this start
   * (agent-secret-requests): redacted like the secrets, never in the environment.
   */
  secretFileValues: SecretValue[];
  /** The thread's live secret files, listed by name in the system prompt (never values). */
  secretFiles: SecretFileEntry[];
  baseEnv: Record<string, string> | undefined;
  factoryGit: Record<string, string> | null;
  /** The paths a sparse worktree leaves off disk; empty for a full checkout. */
  sparseExcluded: string[];
  /** The ports its worktree was given; empty in the project's own checkout. */
  worktreePorts: PortAllocation[];
}

/**
 * The two loads of a start. Both reject on a failure that must stop the start
 * (a project secret that cannot be read); the manager's single failure path
 * marks the thread failed.
 */
export interface LaunchInputsLoader {
  loadTooling(request: LaunchToolingRequest): Promise<LaunchTooling>;
  loadEnvironment(request: LaunchEnvironmentRequest): Promise<LaunchEnvironment>;
}

/** The functions the default loader composes; tests replace them. */
export interface LaunchInputsSources {
  resolveActiveAgentProfile: typeof resolveActiveAgentProfile;
  resolveAgentTooling: typeof resolveAgentTooling;
  effectiveToolLists: (input: StartToolsInput) => Promise<StartTools>;
  prepareAgentGithub: typeof prepareAgentGithub;
  prepareReadOnlyStart: typeof prepareReadOnlyStart;
  loadProjectSecrets: (threadId: string) => ReturnType<typeof loadProjectSecrets>;
  buildAgentEnv: typeof buildAgentEnv;
  loadFactoryGitConfig: typeof loadFactoryGitConfig;
  takeSecretFiles: (input: {
    threadId: string;
    userId: string;
  }) => ReturnType<typeof takeSecretFiles>;
  grantArtifactCommand: typeof grantArtifactCommand;
  grantCodeTourCommand: typeof grantCodeTourCommand;
  readSparseExcludedPaths: (cwd: string) => Promise<string[]>;
  readWorktreePorts: typeof readWorktreePorts;
}

const DEFAULT_SOURCES: LaunchInputsSources = {
  resolveActiveAgentProfile,
  resolveAgentTooling,
  effectiveToolLists: (input) => effectiveToolLists(input),
  prepareAgentGithub,
  prepareReadOnlyStart,
  loadProjectSecrets: (threadId) => loadProjectSecrets(threadId),
  buildAgentEnv,
  loadFactoryGitConfig,
  takeSecretFiles: (input) => takeSecretFiles(input),
  grantArtifactCommand,
  grantCodeTourCommand,
  readSparseExcludedPaths,
  readWorktreePorts,
};

/** The `funny-artifact` variables of a thread that gets the command, else none. */
async function artifactCommandEnv(
  sources: LaunchInputsSources,
  threadId: string,
  thread: RuntimeThreadRecord | undefined,
): Promise<Record<string, string>> {
  if (!thread?.userId || !canUseArtifactCommand(thread)) return {};
  return sources.grantArtifactCommand({ threadId, userId: thread.userId });
}

export function createLaunchInputsLoader(
  sources: LaunchInputsSources = DEFAULT_SOURCES,
): LaunchInputsLoader {
  return {
    async loadTooling(request) {
      const { threadId, thread, provider, cwd } = request;
      const profile = await sources.resolveActiveAgentProfile(thread, provider);
      // From the thread, at every start: a watcher's or a command's wake runs
      // under the same lists as its owner's message.
      const tools = await sources.effectiveToolLists({
        thread,
        // The checkout the saved "always allow" rules were saved for.
        projectPath: thread?.worktreePath ?? cwd,
        override: request.override,
      });
      const tooling = await sources.resolveAgentTooling({
        threadId,
        thread,
        projectPath: request.projectPath,
        provider,
        mcpServers: request.mcpServers,
        disallowedTools: tools.disallowedTools,
        permissionMode: request.permissionMode,
        // Project MCP servers are read from the profile's Claude config dir.
        claudeConfigDir: profile.env.CLAUDE_CONFIG_DIR,
        cwd,
      });
      return { profile, tooling, tools };
    },

    async loadEnvironment(request) {
      const { threadId, thread, cwd, provider, assetsDir } = request;
      const userId = thread?.userId;
      // git and gh in a sandbox use the thread's GitHub App token, renewed in place.
      await sources.prepareAgentGithub(threadId);
      const readOnly = await sources.prepareReadOnlyStart({
        thread,
        threadId,
        cwd,
        userId,
        provider,
      });
      // A failure to read them stops the start, never a secret silently missing.
      let secrets: SecretValue[] = [];
      if (thread && receivesProjectSecrets(thread)) {
        const loaded = await sources.loadProjectSecrets(threadId);
        if (loaded.isErr()) throw new Error(loaded.error);
        secrets = loaded.value;
      }
      let baseEnv = await sources.buildAgentEnv({ threadId, userId, provider, assetsDir });
      // Answered `file` secret requests, written before the agent reads them. A
      // value the server handed over and the runner could not write stops the
      // start: the server no longer has it.
      let secretFileValues: SecretValue[] = [];
      let secretFiles: SecretFileEntry[] = [];
      if (userId && !readOnly) {
        const taken = await sources.takeSecretFiles({ threadId, userId });
        if (taken.isErr()) throw new Error(taken.error);
        secretFileValues = taken.value.values;
        secretFiles = taken.value.files;
        baseEnv = { ...baseEnv, FUNNY_SECRET_FILES_DIR: taken.value.dir };
      }
      // The `funny-artifact` command (form-artifacts): its token is in the
      // environment only of a thread that may publish in its owner's name.
      baseEnv = { ...baseEnv, ...(await artifactCommandEnv(sources, threadId, thread)) };
      if (userId && !readOnly) {
        baseEnv = {
          ...baseEnv,
          ...(await sources.grantCodeTourCommand({ threadId, userId })),
        };
      }
      // Written to disk only for a thread that gets it.
      const factoryGit = receivesFactoryGit(thread, readOnly !== null)
        ? await sources.loadFactoryGitConfig()
        : null;
      // Only funny's worktrees are made sparse; a local thread's checkout is the user's.
      const sparseExcluded =
        thread?.mode === 'worktree' ? await sources.readSparseExcludedPaths(cwd) : [];
      return {
        readOnly,
        secrets,
        secretFileValues,
        secretFiles,
        baseEnv,
        factoryGit,
        sparseExcluded,
        worktreePorts: sources.readWorktreePorts(cwd),
      };
    },
  };
}
