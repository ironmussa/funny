/**
 * The options `SDKClaudeProcess` gives to the Claude Agent SDK's `query()`,
 * built whole by `claudeSdkOptions`. Which limit wins when a start asks for
 * several is decided here only: do not change the options it returns.
 */

import { homedir } from 'node:os';

import type { McpServerConfig, Options, PermissionMode } from '@anthropic-ai/claude-agent-sdk';
import type { JsonObject } from '@funny/shared/json';
import { scrubSensitiveEnv } from '@funny/shared/lib/child-env';
import { isRestrictingToolPolicy } from '@funny/shared/tool-policy';

import { createDebugLogger } from '../debug.js';
import type { ClaudeToolGate } from './claude-tool-gate.js';
import { gitMetadataDirectories } from './git-metadata.js';
import { resolveWritableNetworkSandbox } from './network-policy.js';
import {
  detectReadOnlySandboxMode,
  providerLoginPaths,
  readOnlySandboxSettings,
  withSettingsHooksOff,
} from './read-only.js';
import { isEffortLevel, isObjectOrNull } from './sdk-claude-helpers.js';
import type { SpawnClaudeCode } from './sdk-claude-spawn.js';
import type { ClaudeProcessOptions } from './types.js';

const dlog = createDebugLogger('sdk');

/**
 * Tools the Claude CLI advertises but that are INERT inside funny's runtime,
 * so we always disallow them to stop the model from silently relying on them.
 *
 * `ScheduleWakeup`: its firing is driven by the interactive CLI's outer loop,
 * which does not exist in SDK/headless mode — funny's query() ends after the
 * turn and the process exits, so the scheduled wake never re-invokes the
 * thread (it just becomes a silent no-op). funny's durable equivalent is the
 * `funny_watch` MCP tool, whose due-time scanner in `agent-watcher-manager.ts`
 * actually wakes the thread via sendMessage(). Disallowing ScheduleWakeup
 * steers the model to funny_watch instead of a wake that never fires.
 */
export const FUNNY_DEAD_CLAUDE_TOOLS = ['ScheduleWakeup'] as const;

/**
 * Merge the always-disallow dead tools with any caller-supplied disallow list,
 * deduped. The dead tools are always present regardless of the caller input.
 */
export function mergeDisallowedTools(callerDisallowed?: string[]): string[] {
  return [...new Set([...FUNNY_DEAD_CLAUDE_TOOLS, ...(callerDisallowed ?? [])])];
}

/** An agent held to a policy (its tools, its network) gets no MCP server but the ones funny passes. */
function getsOnlyFunnysServers(options: ClaudeProcessOptions): boolean {
  return isRestrictingToolPolicy(options.toolPolicy ?? 'default') || !!options.networkPolicy;
}

/** What the options need from the process that starts the query. */
export interface ClaudeQueryParts {
  executablePath: string;
  abortController: AbortController;
  gate: Pick<ClaudeToolGate, 'preapprovedTools' | 'answerPrompt' | 'classifierDecides'>;
  preToolUse: (
    input: any,
    toolUseID: string | undefined,
    context: { signal: AbortSignal },
  ) => Promise<any>;
  /** Spawns Claude Code, unless the start brings its own spawn function. */
  spawn: SpawnClaudeCode;
  /** What the SDK reads of Claude Code's stderr: nothing while a spawn function is set. */
  onSdkStderr: (text: string) => void;
}

/** The environment of the Claude Code process. */
function claudeEnv(options: ClaudeProcessOptions): Options['env'] {
  // Increase API_TIMEOUT_MS so interactive hooks (AskUserQuestion, ExitPlanMode)
  // don't get killed by the default 600s HTTP timeout while waiting for user input.
  // 4 hours = 14_400_000ms — enough for any realistic user response time.
  // Strip CLAUDECODE to prevent "nested session" detection when the runner
  // itself runs inside a Claude Code terminal or after a previous query()
  // mutated process.env. Use both delete and empty-string assignment because
  // Bun's process.env Proxy doesn't always propagate `delete` to the real
  // OS environ inherited by child processes.
  process.env.CLAUDECODE = '';
  delete process.env.CLAUDECODE;
  const {
    CLAUDECODE: _cc,
    CLAUDE_CODE_ENTRY_POINT: _ep,
    ...cleanEnv
  } = scrubSensitiveEnv(process.env);
  return {
    ...cleanEnv,
    ...options.env,
    CLAUDECODE: undefined,
    CLAUDE_CODE_ENTRY_POINT: undefined,
    API_TIMEOUT_MS: process.env.API_TIMEOUT_MS ?? '14400000',
    // Emit `session_state_changed` so trackInputLifetime() sees the
    // authoritative idle signal once background work is done.
    CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1',
  };
}

type Permission = Pick<Options, 'permissionMode' | 'allowDangerouslySkipPermissions'>;

const BYPASS: Permission = {
  permissionMode: 'bypassPermissions',
  allowDangerouslySkipPermissions: true,
};

/** The permission mode: read-only first, then the caller's sandbox, then the mode asked for. */
function permissionOf(options: ClaudeProcessOptions): Permission {
  // Never bypassed, whatever the start asks for or runs in.
  if (options.readOnly) return { permissionMode: 'default' };
  // A custom spawn function is a sandboxed execution (e.g., Podman): bypass all
  // permission checks — the container IS the sandbox.
  if (options.spawnClaudeCodeProcess || options.permissionMode === BYPASS.permissionMode) {
    return BYPASS;
  }
  if (!options.permissionMode) return {};
  // SAFETY: `resolvePermissionMode` (orchestrator) maps funny's modes onto
  // the Claude SDK's own; any other value is passed through for the SDK to
  // refuse, as it always was.
  return { permissionMode: options.permissionMode as PermissionMode };
}

type Confinement = Pick<Options, 'settingSources' | 'settings' | 'sandbox'>;

/** The OS sandbox of the agent's commands and the settings files it loads. */
async function confinementOf(options: ClaudeProcessOptions): Promise<Confinement> {
  const { cwd, networkPolicy } = options;
  // Read-only (see read-only.ts): the OS sandbox holds Bash to reading, the
  // hook denies every other tool, and the checkout's settings are not loaded.
  if (options.readOnly) {
    const mode = await detectReadOnlySandboxMode();
    const sandbox = readOnlySandboxSettings(
      cwd,
      homedir(),
      mode,
      process.getuid?.() ?? 0,
      [
        ...(options.readOnlyHiddenPaths ?? []),
        ...providerLoginPaths({ ...process.env, ...options.env }),
      ],
      await gitMetadataDirectories(cwd),
    );
    dlog.info('Read-only agent sandbox', { mode, cwd });
    // Hooks from the settings files and plugins run outside the sandbox, on
    // the host, at every tool call (a command-rewriting one, like RTK's,
    // also turned `ls` into `rtk ls`, which prints nothing in the sandbox).
    // funny's own pre-tool hook is an SDK callback and keeps running.
    return { sandbox, settingSources: ['user'], settings: withSettingsHooksOff(undefined) };
  }
  // A writable agent's commands go in the sandbox its network policy asks for.
  if (networkPolicy) {
    const { mode, sandbox } = await resolveWritableNetworkSandbox(cwd, networkPolicy);
    dlog.info('Writable agent network sandbox', { mode, cwd });
    // The checkout's settings could name commands to run outside the sandbox
    // or more hosts, and its hooks run on the host; the agent writes there.
    return { sandbox, settingSources: ['user'], settings: withSettingsHooksOff(undefined) };
  }
  return { settingSources: ['user', 'project'] };
}

/**
 * Fast mode (speed): enabled via the inline `settings` layer, which sits
 * above user/project settings, on top of the ones the agent is held with.
 * `fastModePerSessionOptIn` keeps it scoped to this run instead of persisting
 * to the user's settings file.
 */
function withFastMode({ settings, ...confinement }: Confinement): Confinement {
  const held = isObjectOrNull(settings) ? settings : undefined;
  return {
    ...confinement,
    settings: { ...held, fastMode: true, fastModePerSessionOptIn: true },
  };
}

/** The options a start may leave out; an absent one is not named at all. */
function optionalParts(options: ClaudeProcessOptions): Partial<Options> {
  const parts: Partial<Options> = {};
  if (options.sessionId) {
    parts.resume = options.sessionId;
    dlog.info('SDK query will resume session', { sessionId: options.sessionId });
  } else {
    dlog.info('SDK query starting fresh (no session to resume)');
  }
  // A policy that refuses tools (an orchestrator) gets the servers funny
  // passes and no other: not the user's, a plugin's or the checkout's.
  // The same for an agent held to a network policy: such a server has the network.
  if (getsOnlyFunnysServers(options)) parts.strictMcpConfig = true;
  // Effort level controls thinking depth (Claude SDK specific).
  // Supported values: 'low' | 'medium' | 'high' | 'xhigh' | 'max'. The SDK
  // rejects unsupported levels per model at runtime; coerce unknown values
  // to 'high' defensively for un-validated callers.
  if (options.effort) parts.effort = isEffortLevel(options.effort) ? options.effort : 'high';
  if (options.mcpServers) {
    // SAFETY: runtime hands Claude its servers Claude-shaped (an SDK config, or a
    // project server converted by `toSdkEntry`); `McpServerMap` keeps only the
    // fields the other agents' converters read.
    parts.mcpServers = options.mcpServers as Record<string, McpServerConfig>;
  }
  return parts;
}

/** The finished options of a start's `query()`. */
export async function claudeSdkOptions(
  options: ClaudeProcessOptions,
  { executablePath, abortController, gate, preToolUse, spawn, onSdkStderr }: ClaudeQueryParts,
): Promise<Options> {
  const confinement = await confinementOf(options);
  return {
    pathToClaudeCodeExecutable: executablePath,
    model: options.model,
    cwd: options.cwd,
    maxTurns: options.maxTurns,
    abortController,
    allowedTools: gate.preapprovedTools(),
    // Always-disallow the inert CLI tools (e.g. ScheduleWakeup) merged with
    // any caller-supplied disallow list, deduped.
    disallowedTools: mergeDisallowedTools(options.disallowedTools),
    // A legacy install is a script (`cli.js`) and runs under Node; a native
    // executable is exec'd directly.
    executable: /\.[cm]?js$/.test(executablePath) ? 'node' : undefined,
    env: claudeEnv(options),
    systemPrompt: options.systemPrefix
      ? { type: 'preset', preset: 'claude_code', append: options.systemPrefix }
      : { type: 'preset', preset: 'claude_code' },
    tools: { type: 'preset', preset: 'claude_code' },
    includeHookEvents: true, // UserPromptSubmit start hooks too (createStartupTracker)
    includePartialMessages: true, // reduced to agent:activity by createActivityTracker
    hooks: {
      PreToolUse: [
        {
          matcher: '.*',
          hooks: [preToolUse],
          // Long timeout so the SDK doesn't auto-deny interactive tools
          // (AskUserQuestion, ExitPlanMode) while waiting for user input.
          // Without this, the SDK's default hook timeout (~3s) fires,
          // generates a deny tool_result, and the model retries — causing
          // duplicate questions in the UI.
          timeout: 14400, // 4 hours, matches API_TIMEOUT_MS
        },
      ],
    },
    // Declaring a permission prompt is what makes the CLI offer
    // AskUserQuestion and ExitPlanMode to the model at all: a
    // non-interactive CLI with no prompt tool drops them from its tool list.
    canUseTool: (toolName, input, context) =>
      // SAFETY: a tool's input comes off the CLI's JSON stream.
      gate.answerPrompt(toolName, input as JsonObject, context),
    // Where the auto mode check is missing, ask with a card instead of refusing.
    askWhenAutoModeCannotCheck: gate.classifierDecides,
    stderr: onSdkStderr,
    // The process of a caller's spawn function is the caller's, stderr included:
    // funny does not read it, and a failed query keeps the SDK's generic error.
    spawnClaudeCodeProcess: options.spawnClaudeCodeProcess ?? spawn,
    ...permissionOf(options),
    ...(options.fastMode ? withFastMode(confinement) : confinement),
    ...optionalParts(options),
  };
}
