/**
 * Pure helpers of `SDKClaudeProcess` (`sdk-claude.ts`): input guards, the
 * sensitive-path check of the PreToolUse hook, background-task bookkeeping
 * predicates and result-message shaping. Kept apart so the process class file
 * holds only the query lifecycle.
 */

import { existsSync } from 'node:fs';

import type { EffortLevel, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { isSensitiveEnvVar, scrubSensitiveEnv } from '@funny/shared/lib/child-env';

import type { CLIMessage, ClaudeProcessOptions } from './types.js';

const SENSITIVE_PATH_TOOLS = new Set(['Bash', 'Edit', 'Write', 'NotebookEdit', 'Read']);
const SENSITIVE_PATH_PATTERNS = [/(?:^|[^A-Za-z0-9_])\.claude(?:[/\s'"`]|$)/, /\.config\/claude/];

export function isString(value: unknown): value is string {
  return typeof value === 'string';
}

/** The fields of a tool call's input that name what it touches; each is checked before use. */
interface ToolPathFields {
  command?: unknown;
  file_path?: unknown;
  notebook_path?: unknown;
}

/** A tool call's input: any non-null object, read only for the fields below. */
function isToolInput(value: unknown): value is ToolPathFields {
  return typeof value === 'object' && value !== null;
}

/** The effort levels the Claude SDK accepts. */
const EFFORT_LEVELS: ReadonlySet<string> = new Set<EffortLevel>([
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);

export function isEffortLevel(value: string): value is EffortLevel {
  return EFFORT_LEVELS.has(value);
}

/** Any object, null included (`Object.assign` skips a null source). */
export function isObjectOrNull(value: unknown): value is object | null {
  return typeof value === 'object';
}

/** The paths (or Bash command) a tool call touches. */
function pathTargets(tool: string, ti: any): string[] {
  if (!isToolInput(ti)) return [];
  if (tool === 'Bash' && isString(ti.command)) return [ti.command];
  const out: string[] = [];
  if (isString(ti.file_path)) out.push(ti.file_path);
  if (isString(ti.notebook_path)) out.push(ti.notebook_path);
  return out;
}

/** Whether a tool call touches Claude's own config (`.claude`, `.config/claude`). */
export function touchesSensitivePath(
  toolName: string,
  toolInput: ToolPathFields | undefined,
): boolean {
  if (!SENSITIVE_PATH_TOOLS.has(toolName)) return false;
  return pathTargets(toolName, toolInput).some((target) =>
    SENSITIVE_PATH_PATTERNS.some((rx) => rx.test(target)),
  );
}

/** A tool's input as the saved rules match it: Bash's command, else the input as JSON. */
export function ruleInputOf(
  toolName: string,
  input: ToolPathFields | null | undefined,
): string | undefined {
  if (!input) return undefined;
  if (toolName === 'Bash' && isString(input.command)) return input.command;
  try {
    return JSON.stringify(input);
  } catch {
    return undefined;
  }
}

export function isSessionIdle(msg: any): boolean {
  return msg.subtype === 'session_state_changed' && msg.state === 'idle';
}

/** `promise`'s value, or null once `ms` passes. The promise must not reject. */
export async function nullAfter<T>(promise: Promise<T | null>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export type ResultMessage = Extract<CLIMessage, { type: 'result' }>;

export function toResultMessage(r: any): ResultMessage {
  return {
    type: 'result',
    subtype: r.subtype,
    is_error: r.is_error,
    duration_ms: r.duration_ms,
    num_turns: r.num_turns,
    result: r.result,
    total_cost_usd: r.total_cost_usd,
    session_id: r.session_id,
    errors: r.errors,
  };
}

export function isEmptySuccessResult(msg: any): boolean {
  return msg.type === 'result' && msg.subtype === 'success' && !msg.is_error && !msg.num_turns;
}

/** A message that shows the resumed session went on to a turn of its own. */
export function continuesSession(msg: any): boolean {
  return (
    msg.type === 'assistant' ||
    msg.type === 'result' ||
    (msg.type === 'system' && msg.subtype === 'init')
  );
}

/** The deny `canUseTool` answers, in the SDK's `PermissionResult` shape. */
interface PermissionDenial {
  behavior: 'deny';
  message: string;
}

/**
 * What `canUseTool` answers when the CLI would ask the user for a tool:
 * no. funny asks through its own channel instead: the runtime reads this
 * sentence from the tool result ("requested permissions to use"), puts the
 * thread in waiting and shows the approval card. The CLI's own reason (a
 * sensitive file, a path outside the project) follows it.
 */
export function unattendedPermissionDenial(
  toolName: string,
  decisionReason?: string,
): PermissionDenial {
  const reason = decisionReason?.trim();
  return {
    behavior: 'deny',
    message:
      `Claude requested permissions to use ${toolName}, but you haven't granted it yet.` +
      (reason ? ` ${reason}` : ''),
  };
}

/** An SDK `user` message (tool results), with every tool result's content as a string. */
export function toUserMessage(sdkMsg: SDKMessage): CLIMessage | null {
  // SAFETY: an SDK `user` message; its `content` is a string or an array of blocks. Only the
  // array case is mapped, and each block is read by `type`, other blocks pass unchanged.
  const raw = sdkMsg as any;
  if (!raw.message?.content) return null;
  // Plain-text content (a user prompt echoed by the SDK) has no tool results to normalize.
  if (!Array.isArray(raw.message.content)) return { type: 'user', message: raw.message };
  // Ensure tool_result content is always a string
  const content = raw.message.content.map((block: any) => {
    if (block.type === 'tool_result' && !isString(block.content)) {
      // Content from Task/subagent tools comes as an array of content blocks
      if (Array.isArray(block.content)) {
        const text = block.content
          .filter((b: any) => b.type === 'text' && b.text)
          .map((b: any) => b.text)
          .join('\n\n');
        return { ...block, content: text };
      }
      return { ...block, content: JSON.stringify(block.content) };
    }
    return block;
  });
  return {
    type: 'user',
    message: { ...raw.message, content },
  };
}

/**
 * The environment of the Claude Code child process, from the one the SDK hands
 * to the spawn hook. The SDK may have merged `process.env` back in, so funny's
 * infrastructure secrets are scrubbed again (security M8) and the nested-session
 * markers dropped. A variable funny delivered on purpose (`delivered`: the
 * launch plan's env, project secrets included) is then put back when the scrub
 * removed it: a project secret named `DATABASE_URL` or `RAILWAY_API_TOKEN` is
 * the user's own value, not the runner's.
 */
export function claudeSpawnEnv(
  sdkEnv: Record<string, string | undefined>,
  delivered: Record<string, string | undefined> | undefined,
): Record<string, string | undefined> {
  const {
    CLAUDECODE: _claudeCode,
    CLAUDE_CODE_ENTRY_POINT: _entryPoint,
    ...env
  } = scrubSensitiveEnv(sdkEnv);
  for (const [name, value] of Object.entries(delivered ?? {})) {
    if (value !== undefined && isSensitiveEnvVar(name)) env[name] = value;
  }
  return env;
}

/**
 * Fails a start whose working directory is gone. Its spawn would fail with
 * ENOENT, which the SDK reports as a broken Claude Code executable. A caller
 * with its own spawn decides where the process runs.
 */
export function requireWorkingDirectory(
  options: Pick<ClaudeProcessOptions, 'cwd' | 'spawnClaudeCodeProcess'>,
): void {
  if (options.spawnClaudeCodeProcess || existsSync(options.cwd)) return;
  throw new Error(`The thread's working directory does not exist: ${options.cwd}`);
}
