/**
 * Shared CLI message types and process options.
 * Extracted from the former claude-process.ts so that consumers
 * (interfaces, agent-runner, message-handler, tests) can import
 * these types without pulling in a concrete process implementation.
 */

import type {
  AgentAccountInfo,
  AgentPlanUsage,
  AgentProvider,
  ContextBreakdown,
  WSAgentActivityData,
} from '@funny/shared';
import type { ToolPolicyId } from '@funny/shared/tool-policy';

import type { McpServerMap } from './mcp-server-map.js';
import type { AgentNetworkPolicy } from './network-policy.js';

// ── CLI Message Types ──────────────────────────────────────────────

export interface CLISystemMessage {
  type: 'system';
  subtype: 'init';
  session_id: string;
  tools?: string[];
  model?: string;
  cwd?: string;
  /**
   * Slash commands the SDK reports as available for this session (names without
   * the leading slash, e.g. "compact"). Captured so the send boundary can
   * reject unknown commands instead of forwarding them to the model as text.
   */
  slashCommands?: string[];
}

/**
 * Mid-session refresh of the available slash commands (e.g. skills discovered
 * dynamically as the agent works in a subdirectory). Replaces the cached list.
 */
export interface CLICommandsChangedMessage {
  type: 'commands_changed';
  /** Command names without the leading slash, including aliases. */
  commands: string[];
  sessionId: string;
}

export interface CLIAssistantMessage {
  type: 'assistant';
  /**
   * The provider guarantees that `message.id` names one logical assistant
   * item across incremental updates. Consumers must not merge an unseen ID
   * into the previous assistant message.
   */
  hasStableMessageId?: boolean;
  message: {
    id: string;
    content: Array<
      | { type: 'text'; text: string }
      | { type: 'tool_use'; id: string; name: string; input: unknown }
    >;
    usage?: { input_tokens: number; output_tokens: number; max_tokens?: number };
  };
  parent_tool_use_id?: string | null;
}

export interface CLIUserMessage {
  type: 'user';
  message: {
    content: Array<{
      type: 'tool_result';
      tool_use_id: string;
      content: string;
      is_error?: boolean;
    }>;
  };
}

export interface CLIResultMessage {
  type: 'result';
  subtype: 'success' | 'error_max_turns' | 'error_during_execution' | 'error_max_budget_usd';
  is_error: boolean;
  duration_ms: number;
  num_turns: number;
  result?: string;
  total_cost_usd: number;
  session_id: string;
  errors?: string[];
}

export interface CLICompactBoundaryMessage {
  type: 'compact_boundary';
  trigger: 'manual' | 'auto';
  preTokens: number;
  /** Context size AFTER compaction (0 when the SDK doesn't report it). */
  postTokens: number;
  sessionId: string;
}

export interface CLIRateLimitInfo {
  status: 'allowed' | 'allowed_warning' | 'rejected';
  resetsAt?: number;
  rateLimitType?: 'five_hour' | 'seven_day' | 'seven_day_opus' | 'seven_day_sonnet' | 'overage';
  utilization?: number;
  overageStatus?: 'allowed' | 'allowed_warning' | 'rejected';
  overageResetsAt?: number;
  isUsingOverage?: boolean;
  surpassedThreshold?: number;
}

export interface CLIRateLimitMessage {
  type: 'rate_limit';
  info: CLIRateLimitInfo;
  sessionId: string;
}

/**
 * The account the provider CLI is logged in with (e.g. Claude SDK `accountInfo()`
 * or ACP session `_meta`) and its plan usage (`/usage`; absent when plan limits
 * do not apply or the provider does not report them).
 */
export interface CLIAccountMessage {
  type: 'account';
  provider?: AgentProvider;
  info: AgentAccountInfo;
  usage?: AgentPlanUsage;
}

/**
 * Where the provider process is in its start, before its first answer: the
 * process is starting, it runs its start hooks (SessionStart, then
 * UserPromptSubmit), or the session is up and the model has the request.
 * Emitted only until the first assistant message of the process.
 */
export interface CLIStartupMessage {
  type: 'startup';
  phase: 'launching' | 'hooks' | 'requesting';
  /** With `hooks`: the hook event running (e.g. `SessionStart`). */
  hookEvent?: string;
  /** With `hooks`: hooks of that event finished and started so far. */
  hooksDone?: number;
  hooksTotal?: number;
  /** With `hooks`: how long the oldest hook still running has run, in ms (absent when none runs). */
  hookWaitMs?: number;
}

/**
 * What the agent is producing between its complete messages (see
 * `WSAgentActivityData`); Claude SDK only, from its partial messages and API
 * retries. Ephemeral: sent to the browser, never stored.
 */
export interface CLIActivityMessage {
  type: 'activity';
  activity: WSAgentActivityData;
}

/** End-of-turn per-category context window breakdown (Claude SDK `getContextUsage`). */
export interface CLIContextBreakdownMessage {
  type: 'context_breakdown';
  breakdown: ContextBreakdown;
}

/**
 * A task the provider CLI runs in the background (a Bash with
 * `run_in_background`, a background subagent) started; `background-tasks.ts`.
 */
export interface CLIBackgroundTaskStartedMessage {
  type: 'background_task_started';
  taskId: string;
  /** The CLI's task type: `local_bash`, `local_agent`, … */
  taskType: string;
  description: string;
  /** The shell command for a Bash task; the description otherwise. */
  command: string;
  /** The file the CLI writes the task's output to, when its tool result named one. */
  outputFile?: string;
}

/** A background task announced by `background_task_started` ended. */
export interface CLIBackgroundTaskEndedMessage {
  type: 'background_task_ended';
  taskId: string;
  status: 'completed' | 'failed' | 'stopped' | 'killed';
}

/** Exact decision supported by a live, structured provider permission request. */
export type PermissionDecision = 'allow_once' | 'allow_always' | 'deny';

/**
 * A provider emitted a live permission request that can be answered on the
 * current process. Unlike inferred tool failures, this carries an opaque id
 * that binds a decision to one specific provider request.
 */
export interface CLIPermissionRequestMessage {
  type: 'permission_request';
  requestId: string;
  toolCallId: string;
  toolName: string;
  toolInput?: string;
  canAlwaysAllow: boolean;
  canDeny: boolean;
  transport: 'codex-acp';
}

export type CLIMessage =
  | CLISystemMessage
  | CLICommandsChangedMessage
  | CLIAssistantMessage
  | CLIUserMessage
  | CLIResultMessage
  | CLICompactBoundaryMessage
  | CLIRateLimitMessage
  | CLIAccountMessage
  | CLIContextBreakdownMessage
  | CLIPermissionRequestMessage
  | CLIStartupMessage
  | CLIBackgroundTaskStartedMessage
  | CLIBackgroundTaskEndedMessage
  | CLIActivityMessage;

/** The call an approval names: a tool and its input, as saved rules read them. */
export interface ApprovedCall {
  toolName: string;
  toolInput?: string;
}

// ── Process Options ────────────────────────────────────────────────

export interface ClaudeProcessOptions {
  prompt: string;
  cwd: string;
  model?: string;
  allowedTools?: string[];
  disallowedTools?: string[];
  /** Standard tools the owner set to Ask: `confirmEdit` and `ask` ask before each call. */
  askTools?: string[];
  /**
   * The call the user just approved for this start, when the approval had to
   * restart the agent: it runs once without asking, and no other call does.
   */
  approvedCall?: ApprovedCall;
  /**
   * The thread's tool policy (openspec `agent-tool-policy`). The pre-tool hook
   * refuses what it refuses before any saved rule or permission mode, for the
   * agent and its sub-agents. Only Claude enforces it.
   */
  toolPolicy?: ToolPolicyId;
  maxTurns?: number;
  sessionId?: string;
  permissionMode?: string;
  /** Original permission mode before provider-specific resolution (e.g., 'confirmEdit', 'ask') */
  originalPermissionMode?: string;
  images?: any[];
  /** Provider identifier — used by AgentProcessOptions, passed through here for convenience. */
  provider?: string;
  /** MCP servers to pass to the SDK query() call (e.g., CDP browser tools) */
  mcpServers?: McpServerMap;
  /** Extra instructions appended to the system prompt (e.g., project instructions). */
  systemPrefix?: string;
  /** Effort level for Claude SDK — controls thinking depth ('low' | 'medium' | 'high' | 'xhigh' | 'max') */
  effort?: string;
  /** Enable Claude fast mode (higher output speed at premium pricing). Claude SDK only. */
  fastMode?: boolean;
  /**
   * The agent may only read (`READ_ONLY_AGENT_TOOLS` in `@funny/shared/models`):
   * Claude runs its Bash in the SDK's OS sandbox (no writes to the checkout, no
   * network, no credentials) and denies every other tool; Codex runs in its
   * `read-only` sandbox. No MCP server is given.
   */
  readOnly?: boolean;
  /** Outbound host allow-list for a writable thread (openspec factory-definition-and-measurement, D3). */
  networkPolicy?: AgentNetworkPolicy;
  /** Read-only: folders besides the checkout its reading tools may read (the role's inputs). */
  readOnlyRoots?: string[];
  /** Read-only: more paths its commands never read (funny's data folder). */
  readOnlyHiddenPaths?: string[];
  /**
   * Deny a Bash call that is only a check (`npx vitest`, `tsc`, `bun run lint`)
   * and point the agent at `mcp__funny__funny_run_checks`. Claude SDK only.
   */
  redirectChecks?: boolean;
  /**
   * Run the Claude SDK process in persistent streaming-input mode so the live
   * turn can be steered (interrupted + redirected) or warm-continued without a
   * respawn. Set when the thread's followUpMode === 'steer'. Claude SDK only.
   */
  steerable?: boolean;
  /** Additional environment variables to pass to the agent subprocess (e.g., API keys). */
  env?: Record<string, string>;
  /** Built-in skill names to disable (Deep Agent only, e.g., ['planning', 'code-review']) */
  builtinSkillsDisabled?: string[];
  /** Additional skill directory paths (Deep Agent only) */
  customSkillPaths?: string[];
  /** Custom agent name (Deep Agent only, default: 'funny-coding-assistant') */
  agentName?: string;
  /** Custom spawn function for sandboxed execution (e.g., Podman container) */
  spawnClaudeCodeProcess?: (options: {
    command: string;
    args: string[];
    cwd?: string;
    env: Record<string, string | undefined>;
    signal: AbortSignal;
  }) => any;
  /**
   * Optional lookup callback for "always allow / always deny" permission
   * rules persisted on the central server. The hook calls it before
   * pausing on confirmEdit / sensitive-path tools — when it resolves with
   * a matching rule, the hook short-circuits with that decision instead
   * of waiting for user approval.
   *
   * Returns `null` when no rule matches. The runtime is expected to
   * swallow lookup errors and resolve to `null`.
   *
   * Lives in `core` as a callback (not a direct import) so this package
   * stays free of server / runtime dependencies.
   */
  permissionRuleLookup?: (query: {
    toolName: string;
    toolInput?: string;
  }) => Promise<{ decision: 'allow' | 'deny' } | null>;

  /**
   * Optional bypass executor invoked by the hook when a tool that touches a
   * sensitive path (e.g. `~/.claude/`) has a matching "allow" rule. The SDK
   * applies its own hardcoded sensitive-path block AFTER the hook returns —
   * so even when we tell it `permissionDecision: 'allow'`, the operation is
   * silently denied. To honor the user's saved rule we execute the operation
   * ourselves here, then surface the result via a synthetic tool_result so
   * the model sees it as success.
   *
   * Should return the text to use as the tool_result on success. Throwing or
   * resolving `null` causes the hook to fall back to the normal allow path
   * (which will end up denied by the SDK's sensitive-path guard, surfacing a
   * fresh permission request to the user).
   */
  bypassExecutor?: (query: {
    toolName: string;
    toolInput: unknown;
    cwd?: string;
  }) => Promise<{ output: string } | null>;
}
