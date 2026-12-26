/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: core
 * @domain type: helper
 * @domain layer: application
 */

import type { CLIAssistantMessage, CLIMessage, CLIRateLimitInfo } from '@funny/core/agents';
import type { FileDiffSummary, ThreadStage, WSAccountLimit } from '@funny/shared';
import { THREAD_STAGE_VALUES } from '@funny/shared/contracts/threads';
import { shellCommandOfTool } from '@funny/shared/tool-policy';

import { log } from '../../lib/logger.js';
import { isObject, isString } from '../../lib/value-guards.js';
import { takeAgentMcpResult } from '../agent-mcp-http.js';
import type { AgentStateTracker } from '../agent-state.js';
import type { PermissionSubject } from '../permission-card.js';
import type { IThreadManager } from '../server-interfaces.js';

/**
 * Decode literal Unicode escape sequences (\uXXXX) that may appear
 * in CLI output when the text was double-encoded or the CLI emits
 * escaped Unicode instead of raw UTF-8 characters.
 */
export function decodeUnicodeEscapes(str: string): string {
  return str.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

/** A tool_use block of an assistant message, as the CLI protocol carries it. */
export type ToolUseBlock = Extract<
  CLIAssistantMessage['message']['content'][number],
  { type: 'tool_use' }
>;

/** A tool's input: the protocol leaves it opaque, so every reader checks its shape. */
export type ToolInput = ToolUseBlock['input'];

/** One part of a tool_result's content: text, or an SDK content block. */
type ToolResultContentPart = string | { type?: string; text?: string } | null;

/** A tool_result's `content`: the CLI sends text, the SDK may send content blocks. */
type ToolResultContent = string | readonly ToolResultContentPart[] | undefined;

/** A stored stage, when it is one of the stages the client draws. */
export function knownStage(stage: string | null | undefined): ThreadStage | undefined {
  return THREAD_STAGE_VALUES.find((value) => value === stage);
}

/** A tool_result content block, before its fields are checked. */
interface ContentBlock {
  type?: unknown;
  text?: unknown;
}

function isContentBlock(value: unknown): value is ContentBlock {
  return typeof value === 'object' && value !== null;
}

/**
 * Normalize a tool_result `content` field to a string. The Anthropic SDK may
 * deliver it as a plain string or as an array of content blocks
 * (`[{ type: 'text', text: '…' }, …]`). Image / non-text blocks are rendered
 * as a placeholder so callers always see a non-empty string when there is
 * any payload at all.
 */
function normalizeToolResultContent(content: ToolResultContent): string {
  if (isString(content)) return content;
  if (Array.isArray(content)) {
    return content
      .map((b: any) => {
        if (isString(b)) return b;
        if (isContentBlock(b)) {
          if (isString(b.text)) return b.text;
          if (b.type === 'image') return '[image]';
        }
        return '';
      })
      .join('');
  }
  return '';
}

/**
 * Resolve a `tool_result` block's text: drains any result recorded by funny's
 * HTTP MCP server for `mcp__*` tools, and backfills when the provider omitted
 * output (e.g. `agy acp` on completed MCP tool calls).
 */
export function resolveToolResultContent(
  threadId: string,
  knownName: string | undefined,
  content: ToolResultContent,
): string {
  const isMcpTool = knownName?.startsWith('mcp__') ?? false;
  const recorded = isMcpTool ? takeAgentMcpResult(threadId, knownName!) : null;
  const provider = normalizeToolResultContent(content);
  return provider || recorded || (isMcpTool ? 'Done' : '');
}

/** Whether the tool asks the user something and waits for the answer. */
export function isInteractiveTool(toolName: string | undefined): boolean {
  return toolName === 'AskUserQuestion' || toolName === 'ExitPlanMode';
}

/** The SDK's own prompt text: its timeout or a hook's denial, not a user's answer. */
const SDK_PERMISSION_PROMPTS = new Set(['Answer questions?', 'Exit plan mode?']);

type AutoDenialReason = 'pendingUserInput' | 'sdkTimeoutPoison' | 'existingAnswer';

/**
 * Why an interactive tool's result is an automatic denial (from the pre-tool
 * hook or the SDK's timeout) and not the user's answer; undefined when it is
 * the answer, or the tool is not interactive.
 */
export function autoDenialReason(
  toolName: string | undefined,
  output: string,
  inputPending: boolean,
  storedOutput: string | null | undefined,
): AutoDenialReason | undefined {
  if (!isInteractiveTool(toolName)) return undefined;
  // The thread still waits for the user's response.
  if (inputPending) return 'pendingUserInput';
  if (SDK_PERMISSION_PROMPTS.has(output.trim())) return 'sdkTimeoutPoison';
  // The user already answered: this result is stale.
  return storedOutput ? 'existingAnswer' : undefined;
}

/**
 * A tool's input as an approval compares it: Bash's raw command, any other
 * tool's JSON (`ruleInputOf` in core reads the same).
 */
function serializeToolInput(toolName: string, input: ToolInput): string | undefined {
  if (!isObject(input)) return undefined;
  if (toolName === 'Bash' && 'command' in input && isString(input.command)) {
    return input.command;
  }
  try {
    return JSON.stringify(input);
  } catch {
    return undefined;
  }
}

/**
 * What the approval card asks about: the tool and its input, or for a funny
 * tool that runs a command, Bash with that command. Approving it then allows
 * Bash, and "always allow" saves a Bash rule, as the pre-tool hook reads them.
 */
export function permissionSubject(toolName: string, input: ToolInput): PermissionSubject {
  const command = shellCommandOfTool(toolName, isObject(input) ? input : undefined);
  if (command !== null) return { toolName: 'Bash', toolInput: command };
  return { toolName, toolInput: serializeToolInput(toolName, input) };
}

type ResultMessage = CLIMessage & { type: 'result' };

/** Machine event for a result: a wait wins, then success without a provider error. */
export function resultEventType(
  isWaitingForUser: boolean,
  subtype: ResultMessage['subtype'],
  providerError: string | undefined,
): 'WAIT' | 'COMPLETE' | 'FAIL' {
  if (isWaitingForUser) return 'WAIT';
  return subtype === 'success' && providerError === undefined ? 'COMPLETE' : 'FAIL';
}

/** The failure fields of a result: why it failed and the error text, when there is one. */
interface ResultErrorFields {
  errorReason: string;
  error: string | undefined;
  /** With `errorReason: 'account_limit'`: the limit's reset and window, as known. */
  accountLimit?: WSAccountLimit;
}

/**
 * The provider's message when the account's usage limit refuses a turn
 * ("You've hit your session limit · resets 2:40pm"). Matched when no rejected
 * rate-limit notice came with it, so a limit is still told apart from other
 * provider errors (openspec `factory-account-limit-pause`, D1).
 */
const ACCOUNT_LIMIT_MESSAGE = /hit your .*limit/i;

/** A rejected rate-limit notice as the turn's account limit: reset in ISO 8601, window. */
function accountLimitFromNotice(info: {
  resetsAt?: number;
  rateLimitType?: string;
}): WSAccountLimit {
  return {
    ...(info.resetsAt ? { resetsAt: new Date(info.resetsAt * 1000).toISOString() } : null),
    ...(info.rateLimitType ? { window: info.rateLimitType } : null),
  };
}

/**
 * Log the provider's rate-limit notice and keep a `rejected` one for the run:
 * a turn that ends on a provider error after it ended on the account's usage
 * limit (factory-account-limit-pause).
 */
export function noteRateLimit(
  state: AgentStateTracker,
  threadId: string,
  info: CLIRateLimitInfo,
): void {
  // A refused request stops the agent: it must show in a search for problems.
  log[info.status === 'rejected' ? 'warn' : 'info']('Rate limit info', {
    namespace: 'agent',
    threadId,
    status: info.status,
    rateLimitType: info.rateLimitType ?? '',
    utilization: info.utilization ?? 0,
    resetsAt: info.resetsAt ?? 0,
    isUsingOverage: info.isUsingOverage ?? false,
  });
  if (info.status === 'rejected')
    state.rateLimitRejected.set(threadId, accountLimitFromNotice(info));
}

/**
 * `errorReason` + `error` for a failed result: the provider error, else the
 * result or errors array. A provider error is `account_limit` when the turn
 * got a rejected rate-limit notice (`rejectedLimit`) or its text is the
 * provider's limit message; any other is `provider_error`.
 */
export function resultErrorFields(
  msg: ResultMessage,
  providerError: string | undefined,
  rejectedLimit?: WSAccountLimit,
): ResultErrorFields {
  if (providerError !== undefined) {
    if (rejectedLimit || ACCOUNT_LIMIT_MESSAGE.test(providerError)) {
      return {
        errorReason: 'account_limit',
        error: providerError,
        accountLimit: rejectedLimit ?? {},
      };
    }
    return { errorReason: 'provider_error', error: providerError };
  }
  const error = msg.result ? decodeUnicodeEscapes(msg.result) : (msg.errors?.[0] ?? undefined);
  return { errorReason: msg.subtype, error };
}

/** Fill +/- for stat-less files from `stats`; files that already have stats are kept. */
export function backfillStats(
  files: FileDiffSummary[],
  stats: Map<string, { additions: number; deletions: number }>,
): FileDiffSummary[] {
  return files.map((f) => {
    const s = f.additions == null ? stats.get(f.path) : undefined;
    return s ? { ...f, additions: s.additions, deletions: s.deletions } : f;
  });
}

/** The thread's owner, cached so an emission does not read the thread every time. */
export async function resolveThreadUserId(
  state: AgentStateTracker,
  threadManager: IThreadManager,
  threadId: string,
): Promise<string | undefined> {
  const cached = state.threadUserIds.get(threadId);
  if (cached) return cached;
  // WS may be temporarily disconnected: the caller goes on without a user.
  const thread = await Promise.resolve()
    .then(() => threadManager.getThread(threadId))
    .catch(() => null);
  if (thread?.userId) state.threadUserIds.set(threadId, thread.userId);
  return thread?.userId;
}
