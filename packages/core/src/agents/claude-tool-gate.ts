/**
 * The decision on every tool call of a Claude agent, taken in the SDK's
 * PreToolUse hook: for the agent and its sub-agents alike. In order: a
 * read-only thread, the thread's tool policy, the questions the user answers in
 * the thread, the redirect of plain checks, the saved rules, then the approvals
 * the thread's mode and Claude's own config folder need.
 *
 * An approval is a card answered on the live process (`ToolApprovals`), so it
 * allows the one call it showed. The model never has to repeat the call.
 *
 * In auto mode Claude Code's own classifier decides what no rule or approval
 * did (openspec auto-mode-classifier). An `allow` from this hook skips it, and
 * so does an entry of `allowedTools`, so the gate gives neither there.
 */
import { resolve } from 'node:path';

import type { PermissionResult, SyncHookJSONOutput } from '@anthropic-ai/claude-agent-sdk';
import { declaredChecks } from '@funny/shared/checks';
import type { JsonObject } from '@funny/shared/json';
import {
  commandToolDenial,
  toolPolicyDenial,
  type ShellToolInput,
} from '@funny/shared/tool-policy';

import { createDebugLogger } from '../debug.js';
import { readProjectConfig } from '../ports/config-reader.js';
import { checkRedirectReason } from './check-redirect.js';
import type { AskedCall } from './permission-queue.js';
import { denyToolUse, readOnlyDenial } from './read-only.js';
import {
  isString,
  touchesSensitivePath,
  unattendedPermissionDenial,
} from './sdk-claude-helpers.js';
import {
  askedCallOf,
  DENIED_BY_RULE,
  mcpAutoAllowWildcards,
  needsApproval,
  ToolApprovals,
} from './tool-approval.js';
import type { CLIPermissionRequestMessage, ClaudeProcessOptions } from './types.js';

const dlog = createDebugLogger('sdk');

const ALLOW = {
  hookSpecificOutput: {
    hookEventName: 'PreToolUse' as const,
    permissionDecision: 'allow' as const,
  },
};

/** No opinion: Claude Code's permission mode decides the call. */
const UNDECIDED: SyncHookJSONOutput = {};

/** A tool's input as Claude sends it; each field is checked before use. */
type ClaudeToolInput = JsonObject & ShellToolInput;

/** The fields of the hook's input the gate reads. */
interface HookInput {
  tool_name?: string;
  tool_input?: ClaudeToolInput;
}

/** What `canUseTool` tells about the call the CLI asks about. */
interface PromptContext {
  signal: AbortSignal;
  toolUseID: string;
  decisionReason?: string;
}

export class ClaudeToolGate {
  readonly approvals: ToolApprovals;
  /** The call a restart was approved for (`approvedCall`), until it ran. */
  private approvedCall: ClaudeProcessOptions['approvedCall'];
  /** Allowed without asking: the start's list and the MCP servers that are not gated. */
  private readonly allowedTools: readonly string[] | undefined;

  constructor(
    private readonly options: ClaudeProcessOptions,
    showCard: (card: CLIPermissionRequestMessage) => void,
  ) {
    this.approvals = new ToolApprovals(showCard);
    this.approvedCall = options.approvedCall;
    this.allowedTools = options.allowedTools && [
      ...options.allowedTools,
      ...mcpAutoAllowWildcards(Object.keys(options.mcpServers ?? {})),
    ];
  }

  /**
   * True when Claude's classifier decides the calls funny does not: auto mode,
   * except on a read-only thread, whose sandbox and hook decide every call.
   */
  get classifierDecides(): boolean {
    return this.options.originalPermissionMode === 'auto' && !this.options.readOnly;
  }

  /**
   * The tools the CLI runs without its own check. None in auto mode: a listed
   * tool skips the classifier, funny's own server included, since
   * `funny_run_command` is a shell.
   */
  preapprovedTools(): string[] | undefined {
    if (this.classifierDecides) return undefined;
    const { allowedTools, mcpServers } = this.options;
    if (!mcpServers) return allowedTools;
    return [...(allowedTools ?? []), ...mcpAutoAllowWildcards(Object.keys(mcpServers))];
  }

  /**
   * The CLI asks a person about a call (`canUseTool`). In auto mode that is the
   * classifier handing over, after several blocks or when it could not check:
   * a card on the live process answers it. In any other mode the denial's words
   * make the runtime show the card, and the answer restarts the agent.
   */
  async answerPrompt(
    toolName: string,
    input: JsonObject,
    { signal, toolUseID, decisionReason }: PromptContext,
  ): Promise<PermissionResult> {
    if (!this.classifierDecides) return unattendedPermissionDenial(toolName, decisionReason);
    dlog.info(`canUseTool ASKING for ${toolName}`, { toolName, decisionReason });
    const call = { ...askedCallOf(toolName, input), toolCallId: toolUseID };
    const answer = await this.approvals.ask(call, signal);
    return answer.allowed
      ? { behavior: 'allow', updatedInput: input }
      : { behavior: 'deny', message: answer.reason };
  }

  async decide(
    input: HookInput,
    toolUseId: string | undefined,
    signal: AbortSignal,
  ): Promise<SyncHookJSONOutput> {
    const toolName = input.tool_name ?? '';

    // Read-only: decided here, before any saved rule (an "always allow" or the
    // sensitive-path executor would act outside the sandbox).
    if (this.options.readOnly) return this.decideReadOnly(toolName, input);

    // A ceiling no saved rule, permission mode or approval opens (openspec
    // agent-tool-policy); then no shell for a thread without Bash.
    const denial =
      toolPolicyDenial(this.options.toolPolicy, toolName) ??
      commandToolDenial(toolName, this.options.disallowedTools);
    if (denial) return denyToolUse(denial);

    // The message handler sets the thread to "waiting" when it sees the
    // tool_use block. When the user answers, AgentRunner kills this process
    // and starts a new one with session resume.
    if (toolName === 'AskUserQuestion' || toolName === 'ExitPlanMode') {
      return holdUntilResumed(toolName, signal);
    }

    // A Bash call that is only a check goes through funny_run_checks instead,
    // so the thread shows its progress (project setting, on by default).
    const redirect = this.checkRedirect(toolName, input.tool_input);
    if (redirect) return redirect;

    return this.decideWithUser(toolName, input, toolUseId, signal);
  }

  private decideReadOnly(toolName: string, input: HookInput): SyncHookJSONOutput {
    const roots = [this.options.cwd, ...(this.options.readOnlyRoots ?? [])];
    const denial = readOnlyDenial(toolName, input.tool_input, roots);
    return denial === null ? ALLOW : denyToolUse(denial);
  }

  /** The saved rules, then the approvals the mode and Claude's config folder need. */
  private async decideWithUser(
    toolName: string,
    input: HookInput,
    toolUseId: string | undefined,
    signal: AbortSignal,
  ): Promise<SyncHookJSONOutput> {
    // funny_run_command and funny_run_checks are decided as the Bash call they stand for.
    const call = askedCallOf(toolName, input.tool_input);
    const sensitive = touchesSensitivePath(toolName, input.tool_input);

    const saved = await this.savedDecision(call);
    if (saved === 'deny') {
      dlog.info(`preToolUseHook DENY via persisted rule for ${toolName}`, { toolName });
      return denyToolUse(DENIED_BY_RULE);
    }
    if (saved === 'allow' || this.takeApprovedCall(call)) {
      dlog.info(`preToolUseHook ALLOW via rule or approval for ${toolName}`, { toolName });
      return this.runAllowed(toolName, input, sensitive);
    }

    if (!this.asks(call.toolName, sensitive)) {
      if (this.classifierDecides) return UNDECIDED;
      dlog.debug(`preToolUseHook ALLOW ${toolName}`);
      return ALLOW;
    }
    dlog.info(`preToolUseHook ASKING for ${toolName}`, { toolName, sensitive });
    const answer = await this.approvals.ask({ ...call, toolCallId: toolUseId ?? '' }, signal);
    if (!answer.allowed) return denyToolUse(answer.reason);
    return this.runAllowed(toolName, input, sensitive);
  }

  /** Whether the user is asked about a call no saved rule decided. */
  private asks(decidedAs: string, sensitive: boolean): boolean {
    const { originalPermissionMode: mode, askTools } = this.options;
    if (needsApproval(decidedAs, { mode, allowedTools: this.allowedTools, askTools })) return true;
    // Even in autoEdit, ask when a tool touches a protected location (e.g.
    // ~/.claude/, ~/.config/claude/): the SDK denies such a call with a generic
    // "sensitive file" message and the agent keeps retrying. Not for a tool on
    // the thread's allow-list, nor in a mode that opted out.
    if (!sensitive || mode === 'bypassPermissions' || mode === 'plan') return false;
    return !this.options.allowedTools?.includes(decidedAs);
  }

  /** The decision of a saved rule; null when none matches or the lookup failed. */
  private async savedDecision(call: AskedCall): Promise<'allow' | 'deny' | null> {
    try {
      return (await this.options.permissionRuleLookup?.(call))?.decision ?? null;
    } catch (err) {
      dlog.warn('permissionRuleLookup threw — falling through to interactive prompt', {
        toolName: call.toolName,
        error: String(err).slice(0, 200),
      });
      return null;
    }
  }

  /** True once, for the call the user approved before this start. */
  private takeApprovedCall(call: AskedCall): boolean {
    const approved = this.approvedCall;
    if (approved?.toolName !== call.toolName || approved.toolInput !== call.toolInput) return false;
    this.approvedCall = undefined;
    return true;
  }

  /**
   * Let an allowed call run. The SDK denies a sensitive path AFTER the hook's
   * decision, even when we say `allow`. Honor the user's answer by performing
   * the operation ourselves and returning a synthetic tool_result via the deny
   * channel: the model treats the permissionDecisionReason as the tool's output.
   */
  private async runAllowed(
    toolName: string,
    input: HookInput,
    sensitive: boolean,
  ): Promise<SyncHookJSONOutput> {
    if (!sensitive || !this.options.bypassExecutor) return ALLOW;
    try {
      const bypass = await this.options.bypassExecutor({
        toolName,
        toolInput: input.tool_input,
        cwd: this.options.cwd,
      });
      if (bypass) {
        dlog.info(`preToolUseHook BYPASS for sensitive ${toolName}`, {
          toolName,
          outputLen: bypass.output.length,
        });
        return denyToolUse(bypass.output);
      }
    } catch (err) {
      dlog.warn('bypassExecutor threw — falling through to plain allow', {
        toolName,
        error: String(err).slice(0, 200),
      });
    }
    return ALLOW;
  }

  /** The deny that points a plain check command at funny_run_checks, or null. */
  private checkRedirect(
    toolName: string,
    toolInput: ShellToolInput | undefined,
  ): SyncHookJSONOutput | null {
    if (!this.options.redirectChecks || toolName !== 'Bash') return null;
    const command = toolInput?.command;
    if (!isString(command)) return null;
    const { cwd } = this.options;
    // Read at each call: the agent may be the one adding the declaration.
    const reason = checkRedirectReason(command, {
      declared: declaredChecks(readProjectConfig(cwd)),
      isHere: (dir) => resolve(cwd, dir) === resolve(cwd),
    });
    if (!reason) return null;
    dlog.info('preToolUseHook REDIRECT check to funny_run_checks', {
      cwd: this.options.cwd,
      command,
    });
    return denyToolUse(reason);
  }
}

/** Hold the hook until the process is killed: the user's answer resumes the session. */
function holdUntilResumed(toolName: string, signal: AbortSignal): Promise<SyncHookJSONOutput> {
  dlog.info(`preToolUseHook PAUSING for ${toolName}`, {
    toolName,
    alreadyAborted: signal.aborted,
  });
  return new Promise((resolve) => {
    const onAbort = () => {
      dlog.info(`preToolUseHook RESUMED (abort signal) for ${toolName}`, { toolName });
      resolve(denyToolUse('Session will resume with user input'));
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
}
