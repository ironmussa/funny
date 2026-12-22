import { homedir } from 'node:os';

import { query } from '@anthropic-ai/claude-agent-sdk';
/**
 * SDKClaudeProcess — adapter that wraps @anthropic-ai/claude-agent-sdk query()
 * behind the IAgentProcess EventEmitter interface.
 *
 * Drop-in replacement for the former ClaudeProcess (CLI subprocess).
 * AgentRunner and AgentMessageHandler work unchanged.
 */
import type {
  McpServerConfig,
  SDKMessage,
  SDKUserMessage,
  Options,
  PermissionMode,
  Query,
} from '@anthropic-ai/claude-agent-sdk';
import { consumeAsync } from '@funny/shared/async';
import { scrubSensitiveEnv } from '@funny/shared/lib/child-env';
import {
  commandToolDenial,
  isRestrictingToolPolicy,
  shellCommandOfTool,
  toolPolicyDenial,
} from '@funny/shared/tool-policy';

import { createDebugLogger } from '../debug.js';
import { toAgentAccountInfo, toAgentPlanUsage } from './account-usage.js';
import { BackgroundTasks } from './background-tasks.js';
import { BaseAgentProcess } from './base-process.js';
import { checkRedirectReason } from './check-redirect.js';
import { claudeExecutableForStart } from './claude-executable.js';
import { toContextBreakdown } from './context-breakdown.js';
import type { IAgentProcess } from './interfaces.js';
import { createActivityTracker } from './live-activity.js';
import { resolveWritableNetworkSandbox } from './network-policy.js';
import {
  detectReadOnlySandboxMode,
  denyToolUse,
  readOnlyDenial,
  readOnlySandboxSettings,
  withSettingsHooksOff,
} from './read-only.js';
import {
  claudeSpawnEnv,
  continuesSession,
  isEffortLevel,
  isEmptySuccessResult,
  isObjectOrNull,
  isSessionIdle,
  isString,
  nullAfter,
  ruleInputOf,
  toResultMessage,
  toUserMessage,
  touchesSensitivePath,
  unattendedPermissionDenial,
  type ResultMessage,
} from './sdk-claude-helpers.js';
import { createStartupTracker } from './startup-progress.js';
import type { CLIMessage, ClaudeProcessOptions } from './types.js';

/**
 * SDKClaudeProcess — adapter that wraps @anthropic-ai/claude-agent-sdk query()
 * behind the IAgentProcess EventEmitter interface.
 *
 * Drop-in replacement for the former ClaudeProcess (CLI subprocess).
 * AgentRunner and AgentMessageHandler work unchanged.
 */

const dlog = createDebugLogger('sdk');

/**
 * MCP servers whose tools must go through the thread's permission mode instead
 * of being auto-allowed. `funny_browser` acts on real (often logged-in) web
 * pages and `funny_desktop` on the user's own desktop apps, so in an
 * ask-before-acting mode each action is approved by the user.
 */
const PERMISSION_GATED_MCP_SERVERS: ReadonlySet<string> = new Set([
  'funny_browser',
  'funny_desktop',
  'funny_device',
]);

/** `mcp__<server>__*` allow-list entries for every server that is not permission-gated. */
export function mcpAutoAllowWildcards(serverNames: string[]): string[] {
  return serverNames.flatMap((name) =>
    PERMISSION_GATED_MCP_SERVERS.has(name) ? [] : [`mcp__${name}__*`],
  );
}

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

/**
 * Detect the Anthropic 400 that fires when a resumed/continued conversation
 * carries a `thinking` / `redacted_thinking` block that was altered from the
 * original response — e.g. a turn interrupted mid-thinking leaves a partial
 * block in the session, which the API rejects on the next turn. Opus models
 * with interleaved thinking are the most exposed. When this happens the
 * session file is poisoned: every resume re-hits the same 400 and the thread
 * is stuck, so we clear the session and let the next message rebuild context.
 */
export function isThinkingBlockError(text: string): boolean {
  return /(?:thinking|redacted_thinking)[\s\S]*?cannot be modified/i.test(text);
}

/**
 * Upper bound on each end-of-turn snapshot request (`getContextUsage`, account
 * usage) before the turn's result is released.
 */
const CONTEXT_BREAKDOWN_TIMEOUT_MS = 3_000;

/** Bound on the account snapshot taken while the session starts. */
const ACCOUNT_AT_START_TIMEOUT_MS = 30_000;

/**
 * How long a held empty resume result (see `screenResumeResult`) waits for the
 * session to continue before it is published anyway.
 */
export const EMPTY_RESUME_RESULT_HOLD_MS = 10_000;

/** How many stderr chunks are kept to word a failed query's error. */
export const STDERR_TAIL_CHUNKS = 50;

/**
 * Append a stderr chunk, keeping only the last {@link STDERR_TAIL_CHUNKS}.
 * Only the tail is read (to word a failed query's error), and a long-lived
 * CLI can print for hours.
 */
export function appendStderrTail(buffer: string[], chunk: string): void {
  buffer.push(chunk);
  if (buffer.length > STDERR_TAIL_CHUNKS) buffer.splice(0, buffer.length - STDERR_TAIL_CHUNKS);
}

export class SDKClaudeProcess extends BaseAgentProcess {
  private activeQuery: Query | null = null;
  private stderrBuffer: string[] = [];

  // ── Input channel (stdin to the CLI) ──────────────────────────
  // Every query runs in streaming-input mode fed by this channel. The SDK
  // closes the CLI's stdin as soon as the channel ends (after the first
  // `result`), and with stdin closed the CLI can no longer reach our
  // PreToolUse hook or in-process MCP servers — so any tool call made after
  // that point (e.g. by a background subagent still running once the main
  // turn has finished) falls back to the CLI's own permission check and is
  // auto-denied. Hence the channel lifetime:
  //  - steerable threads (followUpMode === 'steer'): open until kill(), so we
  //    can interrupt() the in-flight turn and push follow-ups live.
  //  - everything else: one-shot, but closed only once the session is truly
  //    over — a `result` with no background tasks still running, or the CLI's
  //    `session_state_changed: idle` signal (see trackInputLifetime).
  private inputQueue: SDKUserMessage[] = [];
  private inputWaiters: Array<() => void> = [];
  private inputClosed = false;
  private backgroundTasks = new BackgroundTasks();
  private taskAnnouncements: CLIMessage[] = [];
  private deferredResult: ResultMessage | null = null;
  private activity = createActivityTracker(); // agent:activity

  // ── Empty resume result (see screenResumeResult) ───────────────
  private modelOutputSeen = false;
  private heldResumeResult: { result: ResultMessage; timer: ReturnType<typeof setTimeout> } | null =
    null;

  constructor(options: ClaudeProcessOptions) {
    super(options);
    // Only steerable threads expose live-reuse hooks. Without these, the
    // orchestrator's sendPrompt/steer branches are skipped for Claude and
    // follow-ups fall back to kill+respawn (the historical behavior).
    if (options.steerable) {
      // SAFETY: this class implements `IAgentProcess`, whose `sendPrompt` is an optional hook the
      // class does not declare; viewing `this` as the interface lets a steerable instance own it.
      (this as IAgentProcess).sendPrompt = this.steerableSendPrompt.bind(this);
      this.steerPrompt = this.steerableSteerPrompt.bind(this);
    }
  }

  private get steerable(): boolean {
    return !!this.options.steerable;
  }

  // ── Overrides ──────────────────────────────────────────────────

  async kill(): Promise<void> {
    dlog.debug('kill() called', { hasActiveQuery: !!this.activeQuery });
    this.closeInput();
    await super.kill();
    // close() forcefully ends the query, stopping all in-flight API calls
    // and preventing further messages from being yielded
    this.activeQuery?.close();
  }

  // ── Steering API (only bound when steerable) ──────────────────

  /**
   * Warm follow-up on the live session: push a new user message. If a turn is
   * in flight the SDK processes it next; if idle it starts immediately. No
   * interrupt — use this for non-steer follow-ups in steerable threads.
   */
  private async steerableSendPrompt(prompt: string, images?: unknown[]): Promise<void> {
    if (!this.activeQuery || this.isAborted || this.hasExited) {
      throw new Error('claude-live-unavailable: no live session to continue');
    }
    this.pushInput(prompt, images);
  }

  /**
   * Steer the live turn: interrupt the in-flight turn, then inject `prompt` on
   * the same streaming session so the model redirects without a respawn.
   */
  private async steerableSteerPrompt(prompt: string, images?: unknown[]): Promise<void> {
    if (!this.activeQuery || this.isAborted || this.hasExited) {
      throw new Error('claude-live-unavailable: no live session to steer');
    }
    // Cancel the in-flight turn FIRST. The interrupted turn still yields a
    // `result`; because the input channel stays open, the prompt we push next
    // drives the following turn instead of ending the session. Pushing only
    // after interrupt() succeeds avoids a double-send if interrupt throws and
    // the orchestrator falls back to the plain sendPrompt path.
    await this.activeQuery.interrupt();
    this.pushInput(prompt, images);
  }

  // ── Input channel plumbing ────────────────────────────────────

  private pushInput(prompt: string, images?: unknown[]): void {
    this.inputQueue.push(this.makeUserMessage(prompt, images));
    const wake = this.inputWaiters.shift();
    if (wake) wake();
  }

  private closeInput(): void {
    this.inputClosed = true;
    const waiters = this.inputWaiters.splice(0);
    for (const wake of waiters) wake();
  }

  private makeUserMessage(prompt: string, images?: unknown[]): SDKUserMessage {
    const content: any[] = [{ type: 'text', text: prompt }];
    if (images?.length) content.push(...images);
    return {
      type: 'user',
      session_id: '',
      message: { role: 'user', content },
      parent_tool_use_id: null,
    };
  }

  private async *consumeInput(): AsyncGenerator<SDKUserMessage, void, unknown> {
    while (true) {
      const next = this.inputQueue.shift();
      if (next) {
        yield next;
        continue;
      }
      if (this.inputClosed) return;
      await new Promise<void>((resolve) => this.inputWaiters.push(resolve));
    }
  }

  // ── Provider-specific run loop ─────────────────────────────────

  protected async runProcess(): Promise<void> {
    const promptInput = this.buildPromptInput();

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
    const sdkEnv = {
      ...cleanEnv,
      ...this.options.env,
      CLAUDECODE: undefined,
      CLAUDE_CODE_ENTRY_POINT: undefined,
      API_TIMEOUT_MS: process.env.API_TIMEOUT_MS ?? '14400000',
      // Emit `session_state_changed` so trackInputLifetime() sees the
      // authoritative idle signal once background work is done.
      CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1',
    };

    dlog.info('runProcess options check', {
      hasSystemPrefix: !!this.options.systemPrefix,
      systemPrefixLength: this.options.systemPrefix?.length ?? 0,
      systemPrefixPreview: this.options.systemPrefix?.slice(0, 120) ?? 'none',
      disallowedTools: this.options.disallowedTools?.join(', ') ?? 'none',
      permissionMode: this.options.permissionMode ?? 'none',
    });

    // Before `query()`: a missing or too-old executable fails the start with
    // an error the thread shows, and nothing is spawned.
    const cli = claudeExecutableForStart({
      model: this.options.model,
      readOnly: this.options.readOnly,
    });
    if (cli.isErr()) throw cli.error;
    const sdkOptions: Options = {
      pathToClaudeCodeExecutable: cli.value.path,
      model: this.options.model,
      cwd: this.options.cwd,
      maxTurns: this.options.maxTurns,
      abortController: this.abortController,
      allowedTools: this.options.allowedTools,
      // Always-disallow the inert CLI tools (e.g. ScheduleWakeup) merged with
      // any caller-supplied disallow list, deduped.
      disallowedTools: mergeDisallowedTools(this.options.disallowedTools),
      // A legacy install is a script (`cli.js`) and runs under Node; a native
      // executable is exec'd directly.
      executable: /\.[cm]?js$/.test(cli.value.path) ? ('node' as const) : undefined,
      env: sdkEnv,
      systemPrompt: this.options.systemPrefix
        ? {
            type: 'preset' as const,
            preset: 'claude_code' as const,
            append: this.options.systemPrefix,
          }
        : { type: 'preset' as const, preset: 'claude_code' as const },
      tools: { type: 'preset', preset: 'claude_code' },
      settingSources: ['user', 'project'],
      includeHookEvents: true, // UserPromptSubmit start hooks too (createStartupTracker)
      includePartialMessages: true, // reduced to agent:activity by createActivityTracker
      hooks: {
        PreToolUse: [
          {
            matcher: '.*',
            hooks: [this.preToolUseHook.bind(this)],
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
      canUseTool: (toolName, _input, { decisionReason }) =>
        Promise.resolve(unattendedPermissionDenial(toolName, decisionReason)),
      stderr: (data: string) => {
        const trimmed = data.trimEnd();
        dlog.error('process stderr', { output: trimmed });
        appendStderrTail(this.stderrBuffer, trimmed);
      },
    };

    if (this.options.sessionId) {
      sdkOptions.resume = this.options.sessionId;
      dlog.info('SDK query will resume session', { sessionId: this.options.sessionId });
    } else {
      dlog.info('SDK query starting fresh (no session to resume)');
    }

    if (this.options.permissionMode) {
      // SAFETY: `resolvePermissionMode` (orchestrator) maps funny's modes onto
      // the Claude SDK's own; any other value is passed through for the SDK to
      // refuse, as it always was.
      sdkOptions.permissionMode = this.options.permissionMode as PermissionMode;
      if (this.options.permissionMode === 'bypassPermissions') {
        sdkOptions.allowDangerouslySkipPermissions = true;
      }
    }

    // Pass custom spawn function for sandboxed execution (e.g., Podman)
    // When sandboxed, bypass all permission checks — the container IS the sandbox
    if (this.options.spawnClaudeCodeProcess) {
      sdkOptions.spawnClaudeCodeProcess = this.options.spawnClaudeCodeProcess;
      sdkOptions.permissionMode = 'bypassPermissions';
      sdkOptions.allowDangerouslySkipPermissions = true;
    }

    // A policy that refuses tools (an orchestrator) gets the servers funny
    // passes and no other: not the user's, a plugin's or the checkout's.
    if (isRestrictingToolPolicy(this.options.toolPolicy ?? 'default')) {
      sdkOptions.strictMcpConfig = true;
    }

    // Read-only (see read-only.ts): the OS sandbox holds Bash to reading, the
    // hook denies every other tool, and the checkout's settings are not loaded.
    if (this.options.readOnly) {
      sdkOptions.permissionMode = 'default';
      delete sdkOptions.allowDangerouslySkipPermissions;
      sdkOptions.settingSources = ['user'];
      // Hooks from the settings files and plugins run outside the sandbox, on
      // the host, at every tool call (a command-rewriting one, like RTK's,
      // also turned `ls` into `rtk ls`, which prints nothing in the sandbox).
      // funny's own pre-tool hook is an SDK callback and keeps running.
      sdkOptions.settings = withSettingsHooksOff(sdkOptions.settings);
      const mode = await detectReadOnlySandboxMode();
      sdkOptions.sandbox = readOnlySandboxSettings(
        this.options.cwd,
        homedir(),
        mode,
        process.getuid?.() ?? 0,
        this.options.readOnlyHiddenPaths ?? [],
      );
      dlog.info('Read-only agent sandbox', { mode, cwd: this.options.cwd });
    } else if (this.options.networkPolicy) {
      const { mode, sandbox } = await resolveWritableNetworkSandbox(
        this.options.cwd,
        this.options.networkPolicy,
      );
      sdkOptions.sandbox = sandbox;
      dlog.info('Writable agent network sandbox', { mode, cwd: this.options.cwd });
    }

    // Custom spawn wrapper to:
    // 1. Strip CLAUDECODE from the child env at spawn-time (prevents "nested
    //    session" detection even if the SDK or Bun re-injects it into the env).
    // 2. On Windows, use 'pipe' stdio to avoid inheriting the server socket.
    if (!sdkOptions.spawnClaudeCodeProcess) {
      const { spawn } = await import('child_process');
      sdkOptions.spawnClaudeCodeProcess = (options: {
        command: string;
        args: string[];
        cwd?: string;
        env: Record<string, string | undefined>;
        signal: AbortSignal;
      }) => {
        // Final CLAUDECODE strip and re-scrub (security M8) in case the SDK
        // re-merged process.env; what funny delivered on purpose is kept.
        const spawnEnv = claudeSpawnEnv(options.env, this.options.env);
        const child = spawn(options.command, options.args, {
          stdio: ['pipe', 'pipe', 'pipe'],
          cwd: options.cwd,
          env: spawnEnv,
          windowsHide: true,
        });
        child.stderr?.on('data', (data: Buffer) => {
          dlog.error('child stderr', { data: data.toString().trimEnd() });
        });
        if (process.platform === 'win32') {
          // On Windows, child.kill('SIGTERM') only kills the immediate process,
          // not the subprocess tree. Use taskkill /F /T to kill the entire tree.
          const killTree = () => {
            if (child.pid != null) {
              try {
                Bun.spawnSync(['taskkill', '/F', '/T', '/PID', String(child.pid)]);
              } catch {
                // Best-effort: process may have already exited
              }
            }
          };
          if (options.signal.aborted) {
            killTree();
          } else {
            const onAbort = () => killTree();
            options.signal.addEventListener('abort', onAbort, { once: true });
            child.once('exit', () => options.signal.removeEventListener('abort', onAbort));
          }
        }
        return child;
      };
    }

    // Pass effort level to control thinking depth (Claude SDK specific).
    // Supported values: 'low' | 'medium' | 'high' | 'xhigh' | 'max'. The SDK
    // rejects unsupported levels per model at runtime; coerce unknown values
    // to 'high' defensively for un-validated callers.
    if (this.options.effort) {
      sdkOptions.effort = isEffortLevel(this.options.effort) ? this.options.effort : 'high';
    }

    // Fast mode (speed): enabled via the inline `settings` layer, which sits
    // above user/project settings. `fastModePerSessionOptIn` keeps it scoped to
    // this run instead of persisting to the user's settings file.
    if (this.options.fastMode) {
      sdkOptions.settings = Object.assign(
        {},
        isObjectOrNull(sdkOptions.settings) ? sdkOptions.settings : undefined,
        { fastMode: true, fastModePerSessionOptIn: true },
      );
    }

    // Pass MCP servers (e.g., CDP browser tools) if provided
    if (this.options.mcpServers) {
      // SAFETY: runtime hands Claude its servers Claude-shaped (an SDK config, or a
      // project server converted by `toSdkEntry`); `McpServerMap` keeps only the
      // fields the other agents' converters read.
      sdkOptions.mcpServers = this.options.mcpServers as Record<string, McpServerConfig>;
      sdkOptions.allowedTools = [
        ...(sdkOptions.allowedTools || []),
        ...mcpAutoAllowWildcards(Object.keys(this.options.mcpServers)),
      ];
    }

    dlog.info('Starting SDK query', {
      executable: sdkOptions.executable,
      model: sdkOptions.model,
      cwd: sdkOptions.cwd,
      hasResume: !!sdkOptions.resume,
      permissionMode: sdkOptions.permissionMode,
      effort: sdkOptions.effort ?? 'default',
    });
    const startup = createStartupTracker((msg) => this.emit('message', msg));
    const gen = query({ prompt: promptInput, options: sdkOptions });
    this.activeQuery = gen;
    // Show the account as soon as the session is up; `accountInfo()` waits for
    // the CLI's initialize, hence the longer bound.
    void this.captureAccount(gen, ACCOUNT_AT_START_TIMEOUT_MS);

    try {
      let msgCount = 0;
      await consumeAsync(
        gen,
        async (sdkMsg) => {
          if (this.isAborted) {
            dlog.debug('Loop aborted, breaking', { msgCount });
            return false;
          }

          if (this.reportActivity(sdkMsg)) return;

          msgCount++;
          dlog.debug(`SDK message #${msgCount}`, {
            type: sdkMsg.type,
            subtype: 'subtype' in sdkMsg ? sdkMsg.subtype : undefined,
          });
          if (this.screenResumeResult(sdkMsg)) return;
          // Before trackInputLifetime: it may close the input channel on this
          // very result, and the breakdown request needs the CLI's stdin.
          await this.captureTurnEndSnapshots(sdkMsg);
          this.trackInputLifetime(sdkMsg);
          for (const announcement of this.takeTaskAnnouncements()) {
            this.emit('message', announcement);
          }

          if (this.handleSyntheticError(sdkMsg)) return;
          startup.next(sdkMsg);

          const cliMsg = this.translateMessage(sdkMsg);
          if (cliMsg) {
            dlog.debug('Translated to CLIMessage', {
              type: cliMsg.type,
              subtype: cliMsg.type === 'result' ? cliMsg.subtype : undefined,
              isError: cliMsg.type === 'result' ? cliMsg.is_error : undefined,
              contentBlocks:
                cliMsg.type === 'assistant' ? cliMsg.message.content.length : undefined,
              toolUseBlocks:
                cliMsg.type === 'assistant'
                  ? cliMsg.message.content
                      .filter((b: any) => b.type === 'tool_use')
                      .map((b: any) => b.name)
                  : undefined,
            });
            this.emit('message', cliMsg);
          }
        },
        { signal: this.abortController.signal },
      );
      dlog.info('SDK query loop finished', { msgCount, aborted: this.isAborted });
    } catch (err: any) {
      if (this.isAborted || err?.name === 'AbortError') {
        dlog.debug('Query cancelled (AbortError)', { aborted: this.isAborted });
      } else {
        // Use captured stderr for a more specific error message when the process
        // exits with a generic error like "Claude Code process exited with code 1"
        const stderrText = this.stderrBuffer.join('\n').trim();
        const parsed = stderrText ? this.parseStderrError(stderrText) : null;
        const errorMsg = parsed ?? String(err);
        dlog.error('Query error', { error: errorMsg.slice(0, 300) });
        this.emit('error', new Error(errorMsg));
      }
    } finally {
      this.activeQuery = null;
      // Nothing followed a held empty resume result: it was the real end.
      this.releaseResumeResult();
      this.finalize();
    }
  }

  /**
   * Synthetic assistant messages (model: "<synthetic>") carry provider errors
   * like "API Error: 529 {...}" as plain text. Render them as a collapsible
   * ProviderError tool card instead of an opaque text bubble. Returns true
   * when `sdkMsg` was one.
   */
  /**
   * Send what the model is producing now (agent:activity). True for a partial
   * message: they come per token and need none of the per-message work.
   */
  private reportActivity(sdkMsg: SDKMessage): boolean {
    const activity = this.activity.next(sdkMsg);
    if (activity) this.emit('message', activity);
    return sdkMsg.type === 'stream_event';
  }

  private handleSyntheticError(sdkMsg: SDKMessage): boolean {
    if (sdkMsg.type !== 'assistant') return false;
    const rawMsg = sdkMsg.message;
    if (rawMsg?.model !== '<synthetic>') return false;
    const errorText = (rawMsg.content ?? [])
      .filter((b: any): b is { text: string } => b?.type === 'text' && typeof b.text === 'string')
      .map((b: any) => b.text)
      .join('\n')
      .trim();
    if (!errorText) return false;
    dlog.info('Synthetic provider error', { preview: errorText.slice(0, 200) });
    this.emitErrorToolCall(errorText);
    // A poisoned thinking block makes the resumed session permanently
    // unusable — signal the orchestrator to drop the sessionId so the
    // next message recovers context from the DB instead of resuming.
    if (isThinkingBlockError(errorText)) {
      dlog.warn('Thinking-block 400 detected — invalidating session');
      this.emit('session-invalidated');
    }
    return true;
  }

  /**
   * Resuming an interrupted session, the CLI first closes the dangling turn
   * itself (a synthetic "No response requested." reply it does not stream)
   * and ends it with a `success` result of 0 turns, then runs the queued
   * prompt in the same process. Published, that result marks the thread
   * completed until the next turn reopens it, and the issue factory ended an
   * agent step on it (issue #343). So on a resumed query, a 0-turn success
   * before any model output is held: dropped as soon as the session goes on
   * to a turn, published when it goes idle, when the query ends, or after
   * EMPTY_RESUME_RESULT_HOLD_MS without anything else (a resume that really
   * did nothing). Returns true when `sdkMsg` is held.
   */
  private screenResumeResult(sdkMsg: SDKMessage): boolean {
    // SAFETY: the helpers below take any SDK message and test `type` / `subtype` before reading
    // anything else; `duration_ms` and `toResultMessage` are reached only for an empty success
    // `result` (`isEmptySuccessResult`), which carries those fields.
    const msg = sdkMsg as any;
    if (this.heldResumeResult) {
      if (isSessionIdle(msg)) this.releaseResumeResult();
      else if (continuesSession(msg)) this.dropResumeResult();
    }
    if (msg.type === 'assistant') this.modelOutputSeen = true;
    if (!this.options.sessionId || this.modelOutputSeen || !isEmptySuccessResult(msg)) return false;

    dlog.info('Holding empty resume result until the session shows whether it continues', {
      durationMs: msg.duration_ms,
    });
    const timer = setTimeout(() => this.releaseResumeResult(), EMPTY_RESUME_RESULT_HOLD_MS);
    timer.unref?.();
    this.heldResumeResult = { result: toResultMessage(msg), timer };
    return true;
  }

  private takeHeldResumeResult(): ResultMessage | null {
    const held = this.heldResumeResult;
    if (!held) return null;
    clearTimeout(held.timer);
    this.heldResumeResult = null;
    return held.result;
  }

  private dropResumeResult(): void {
    if (this.takeHeldResumeResult())
      dlog.info('Dropped empty resume result: the session continued');
  }

  /** Publish a held empty resume result: it was the end of the run after all. */
  private releaseResumeResult(): void {
    const result = this.takeHeldResumeResult();
    // A killed process ends as stopped, not with this result.
    if (!result || this.isAborted) return;
    if (this.backgroundTasks.size > 0) {
      this.deferredResult = result;
      return;
    }
    this.emit('message', result);
    // The result would have closed the one-shot input channel.
    // SAFETY: `trackInputLifetime` reads only `type` (and `subtype` fields of `system` messages), so
    // a bare `result` stub takes its `type === 'result'` branch, as the real result did.
    this.trackInputLifetime({ type: 'result' } as SDKMessage);
  }

  /**
   * End-of-turn snapshots that need the CLI's stdin (context breakdown and
   * account usage), requested together so the result waits for one timeout
   * at most.
   */
  private async captureTurnEndSnapshots(sdkMsg: { type: string }): Promise<void> {
    const q = this.activeQuery;
    if (sdkMsg.type !== 'result' || !q || this.isAborted || this.inputClosed) return;
    await Promise.all([this.captureContextBreakdown(sdkMsg), this.captureAccount(q)]);
  }

  /**
   * Ask the live session for its per-category context usage and emit it as a
   * `context_breakdown` message. `summary` detail answers from the last
   * response's usage plus local estimates — no token-count API calls. Best
   * effort: a failure or timeout only means the hover card shows no breakdown.
   * Only end-of-turn `result` messages trigger a snapshot.
   */
  private async captureContextBreakdown(sdkMsg: { type: string }): Promise<void> {
    const q = this.activeQuery;
    if (sdkMsg.type !== 'result' || !q || this.isAborted || this.inputClosed) return;
    const res = await nullAfter(
      q.getContextUsage({ detail: 'summary' }).catch((cause: unknown) => {
        dlog.debug('getContextUsage failed', { error: String(cause) });
        return null;
      }),
      CONTEXT_BREAKDOWN_TIMEOUT_MS,
    );
    if (!res || this.isAborted) return;
    this.emit('message', { type: 'context_breakdown', breakdown: toContextBreakdown(res) });
  }

  /**
   * Ask the session which account it is logged in with and how much of the
   * plan it has used, and emit both as an `account` message (shown above the
   * context usage). `accountInfo()` answers from the CLI's initialize; the
   * usage is one request to the claude.ai usage endpoint, skipping the local
   * transcript scan. Best effort, bounded like the context breakdown: a
   * failure only means the hover card shows less.
   */
  private async captureAccount(q: Query, timeoutMs = CONTEXT_BREAKDOWN_TIMEOUT_MS): Promise<void> {
    const ask = <T>(what: string, call: () => Promise<T>): Promise<T | null> =>
      nullAfter(
        Promise.resolve()
          .then(call)
          .catch((cause: unknown) => {
            dlog.debug(`${what} failed`, { error: String(cause) });
            return null;
          }),
        timeoutMs,
      );
    const info = await ask('accountInfo', () => q.accountInfo());
    if (!info || this.isAborted) return;
    // Plan limits only exist for a claude.ai login.
    const planLimitsApply = !info.apiProvider || info.apiProvider === 'firstParty';
    const usage = planLimitsApply
      ? await ask('usage', () =>
          q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
        )
      : null;
    if (this.isAborted) return;
    this.emit('message', {
      type: 'account',
      provider: 'claude',
      info: toAgentAccountInfo(info),
      usage: usage ? toAgentPlanUsage(usage) : undefined,
    });
  }

  // ── Prompt building ─────────────────────────────────────────────

  private buildPromptInput(): AsyncIterable<any> {
    // Always streaming-input mode: a plain string prompt makes the SDK treat
    // the query as single-turn and close stdin at the first `result`, cutting
    // off background subagents (see the input-channel comment above).
    this.pushInput(this.options.prompt, this.options.images);
    return this.consumeInput();
  }

  /**
   * Decide when a non-steerable query's input channel may close. Background
   * tasks (subagents / Bash launched with run_in_background) keep running
   * after the main turn's `result` and still need the hook + MCP round-trip,
   * so we only close once no background task is pending.
   */
  private trackInputLifetime(sdkMsg: SDKMessage): void {
    const msg = sdkMsg;
    this.trackBackgroundTasks(msg);
    if (this.inputClosed || this.steerable || this.backgroundTasks.size > 0) return;
    // `session_state_changed: idle` also fires right after a turn whose
    // background Bash is still running, so neither signal alone means "done".
    if (msg.type === 'result' || isSessionIdle(msg)) this.closeInput();
  }

  /** Which background tasks run, and their starts and ends to emit (`background-tasks.ts`). */
  private trackBackgroundTasks(msg: SDKMessage): void {
    this.taskAnnouncements.push(...this.backgroundTasks.observe(msg));
  }

  private takeTaskAnnouncements(): CLIMessage[] {
    const out = this.taskAnnouncements;
    this.taskAnnouncements = [];
    return out;
  }

  /**
   * Stop one of the session's background tasks (cancelling its job in funny).
   * False when the session can no longer reach the CLI or the CLI refused.
   */
  // fallow-ignore-next-line unused-class-member -- called through IAgentProcess by the orchestrator
  async stopBackgroundTask(taskId: string): Promise<boolean> {
    const q = this.activeQuery;
    if (!q || this.isAborted || this.inputClosed) return false;
    try {
      await q.stopTask(taskId);
      return true;
    } catch (cause) {
      dlog.warn('stopTask failed', { taskId, error: String(cause) });
      return false;
    }
  }

  /**
   * Idle with a background task still running is only the end of a turn; the
   * task's notification starts another one. Otherwise release the deferred result.
   */
  private takeResultOnIdle(): CLIMessage | null {
    if (this.backgroundTasks.size > 0) return null;
    const result = this.deferredResult;
    this.deferredResult = null;
    return result;
  }

  // ── PreToolUse hook ─────────────────────────────────────────────

  /**
   * AskUserQuestion / ExitPlanMode: hold the hook until the process is killed.
   * The message handler already sets the thread to "waiting" when it sees the
   * tool_use block. When the user answers, AgentRunner kills this process and
   * starts a new one with session resume.
   */
  private holdUntilResumed(toolName: string, input: any, signal: AbortSignal): Promise<any> {
    dlog.info(`preToolUseHook PAUSING for ${toolName}`, {
      toolName,
      alreadyAborted: signal.aborted,
      inputKeys: Object.keys(input),
    });
    return new Promise<any>((resolve) => {
      const onAbort = () => {
        dlog.info(`preToolUseHook RESUMED (abort signal) for ${toolName}`, { toolName });
        resolve({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: 'Session will resume with user input',
          },
        });
      };
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  /** The deny that points a plain check command at funny_run_checks, or null. */
  private checkRedirect(
    toolName: string,
    toolInput: { readonly command?: unknown } | undefined,
  ): object | null {
    if (!this.options.redirectChecks || toolName !== 'Bash') return null;
    const command = toolInput?.command;
    if (!isString(command)) return null;
    const reason = checkRedirectReason(command);
    if (!reason) return null;
    dlog.info('preToolUseHook REDIRECT check to funny_run_checks', {
      cwd: this.options.cwd,
      command,
    });
    return denyToolUse(reason);
  }

  private async preToolUseHook(
    input: any,
    _toolUseID: string | undefined,
    { signal }: { signal: AbortSignal },
  ): Promise<any> {
    const toolName: string = input.tool_name ?? '';

    // Read-only: decided here, before any saved rule (an "always allow" or the
    // sensitive-path executor would act outside the sandbox).
    if (this.options.readOnly) {
      const denial = readOnlyDenial(toolName, input.tool_input, [
        this.options.cwd,
        ...(this.options.readOnlyRoots ?? []),
      ]);
      if (denial === null) {
        return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } };
      }
      return denyToolUse(denial);
    }

    // The thread's tool policy: a ceiling no saved rule, permission mode or
    // approval opens (openspec agent-tool-policy). A sub-agent's calls come
    // through this same hook.
    const policyDenial = toolPolicyDenial(this.options.toolPolicy, toolName);
    if (policyDenial) return denyToolUse(policyDenial);

    // funny's own tools that run a command: no shell for a thread without Bash.
    const commandDenial = commandToolDenial(toolName, this.options.disallowedTools);
    if (commandDenial) return denyToolUse(commandDenial);

    // For AskUserQuestion / ExitPlanMode: hold the hook until the process
    // is killed. The message handler already sets the thread to "waiting"
    // when it sees the tool_use block. When the user answers, AgentRunner
    // kills this process and starts a new one with session resume.
    if (toolName === 'AskUserQuestion' || toolName === 'ExitPlanMode') {
      return this.holdUntilResumed(toolName, input, signal);
    }

    // A Bash call that is only a check goes through funny_run_checks instead,
    // so the thread shows its progress (project setting, on by default).
    const redirect = this.checkRedirect(toolName, input.tool_input);
    if (redirect) return redirect;

    // File-editing tools in confirmEdit mode: pause until user approves.
    // Same pattern as AskUserQuestion — hold the hook, the message handler
    // detects the permission denial, transitions the thread to "waiting",
    // and the client shows the PermissionApprovalCard. When the user
    // approves, AgentRunner kills this process and resumes with approval.
    // Skip if the tool is already in allowedTools (user chose "Always Allow").
    const CONFIRM_EDIT_TOOLS = new Set(['Edit', 'Write', 'Bash', 'NotebookEdit']);
    // funny_run_command and funny_run_checks are decided as the Bash call they stand for.
    const shellCommand = shellCommandOfTool(toolName, input.tool_input);
    const decidedAs = shellCommand === null ? toolName : 'Bash';
    const isExplicitlyAllowed = this.options.allowedTools?.includes(decidedAs);

    const serializedToolInputForRule = shellCommand ?? ruleInputOf(toolName, input.tool_input);

    // Sensitive-path detection — used by both the persisted-rule lookup
    // (for the bypass executor) and the regular sensitive-path guard below.
    const touchesSensitive = touchesSensitivePath(toolName, input.tool_input);

    // Consult persisted "always allow / always deny" rules first. The
    // runtime injects this lookup; in tests / standalone runs it may be
    // undefined. Errors inside the lookup are swallowed by the caller.
    if (this.options.permissionRuleLookup) {
      try {
        const match = await this.options.permissionRuleLookup({
          toolName: decidedAs,
          toolInput: serializedToolInputForRule,
        });
        if (match?.decision === 'allow') {
          // Sensitive paths trigger an SDK-internal block AFTER the hook
          // decision, even when we say `allow`. Honor the user's saved rule
          // by performing the operation ourselves and returning a synthetic
          // tool_result via the deny channel — the model treats the
          // permissionDecisionReason as the tool's output.
          if (touchesSensitive && this.options.bypassExecutor) {
            try {
              const bypass = await this.options.bypassExecutor({
                toolName,
                toolInput: input.tool_input,
                cwd: this.options.cwd,
              });
              if (bypass) {
                dlog.info(`preToolUseHook BYPASS via persisted rule for sensitive ${toolName}`, {
                  toolName,
                  outputLen: bypass.output.length,
                });
                return {
                  hookSpecificOutput: {
                    hookEventName: 'PreToolUse',
                    permissionDecision: 'deny',
                    permissionDecisionReason: bypass.output,
                  },
                };
              }
            } catch (err) {
              dlog.warn('bypassExecutor threw — falling through to plain allow', {
                toolName,
                error: String(err).slice(0, 200),
              });
            }
          }
          dlog.info(`preToolUseHook ALLOW via persisted rule for ${toolName}`, { toolName });
          return {
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              permissionDecision: 'allow',
            },
          };
        }
        if (match?.decision === 'deny') {
          dlog.info(`preToolUseHook DENY via persisted rule for ${toolName}`, { toolName });
          return {
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              permissionDecision: 'deny',
              permissionDecisionReason: 'Denied by saved permission rule',
            },
          };
        }
      } catch (err) {
        dlog.warn('permissionRuleLookup threw — falling through to interactive prompt', {
          toolName,
          error: String(err).slice(0, 200),
        });
      }
    }

    if (
      this.options.originalPermissionMode === 'confirmEdit' &&
      CONFIRM_EDIT_TOOLS.has(decidedAs) &&
      !isExplicitlyAllowed
    ) {
      dlog.info(`preToolUseHook PAUSING for ${toolName} (confirmEdit mode)`, {
        toolName,
        alreadyAborted: signal.aborted,
      });
      return new Promise<any>((resolve) => {
        const onAbort = () => {
          dlog.info(`preToolUseHook RESUMED (abort signal) for ${toolName} (confirmEdit)`, {
            toolName,
          });
          resolve({
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              permissionDecision: 'deny',
              permissionDecisionReason: 'Waiting for user approval in confirmEdit mode',
            },
          });
        };
        if (signal.aborted) {
          onAbort();
        } else {
          signal.addEventListener('abort', onAbort, { once: true });
        }
      });
    }

    // Sensitive-path guard: even in autoEdit, pause when a tool touches a
    // protected location (e.g. ~/.claude/, ~/.config/claude/). Without this,
    // the SDK silently denies the call with a generic "sensitive file"
    // message and the user never sees a permission prompt — the agent just
    // keeps retrying. Skip when the tool was explicitly allowed (user chose
    // "Always Allow") or the user has opted into bypassPermissions/plan.
    // Reuses `touchesSensitive` computed above for the rule lookup.
    const modeAllowsBypass =
      this.options.originalPermissionMode === 'bypassPermissions' ||
      this.options.originalPermissionMode === 'plan';
    if (touchesSensitive && !isExplicitlyAllowed && !modeAllowsBypass) {
      dlog.info(`preToolUseHook PAUSING for ${toolName} (sensitive path)`, {
        toolName,
        alreadyAborted: signal.aborted,
      });
      return new Promise<any>((resolve) => {
        const onAbort = () => {
          dlog.info(`preToolUseHook RESUMED (abort signal) for ${toolName} (sensitive path)`, {
            toolName,
          });
          resolve({
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              permissionDecision: 'deny',
              permissionDecisionReason: 'Waiting for user approval — sensitive path',
            },
          });
        };
        if (signal.aborted) {
          onAbort();
        } else {
          signal.addEventListener('abort', onAbort, { once: true });
        }
      });
    }

    dlog.debug(`preToolUseHook ALLOW ${toolName}`);

    // Auto-allow all other tools
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'allow',
      },
    };
  }

  // ── Message translation ─────────────────────────────────────────

  private translateMessage(sdkMsg: SDKMessage): CLIMessage | null {
    switch (sdkMsg.type) {
      case 'system':
        if (isSessionIdle(sdkMsg)) return this.takeResultOnIdle();
        if ('subtype' in sdkMsg && sdkMsg.subtype === 'init') {
          return {
            type: 'system',
            subtype: 'init',
            session_id: sdkMsg.session_id,
            tools: sdkMsg.tools,
            model: sdkMsg.model,
            cwd: sdkMsg.cwd,
            // `slash_commands` is a string[] of command names (no leading slash).
            slashCommands: sdkMsg.slash_commands ?? [],
          };
        }
        if ('subtype' in sdkMsg && sdkMsg.subtype === 'commands_changed') {
          const raw = sdkMsg;
          // SlashCommand objects → flat list of names + aliases (no leading slash).
          const commands: string[] = (raw.commands ?? []).flatMap(
            (c: { name?: string; aliases?: string[] }) =>
              [c.name, ...(c.aliases ?? [])].filter((n): n is string => !!n),
          );
          return { type: 'commands_changed', commands, sessionId: raw.session_id ?? '' };
        }
        if ('subtype' in sdkMsg && sdkMsg.subtype === 'compact_boundary') {
          const raw = sdkMsg;
          return {
            type: 'compact_boundary',
            trigger: raw.compact_metadata?.trigger ?? 'auto',
            preTokens: raw.compact_metadata?.pre_tokens ?? 0,
            postTokens: raw.compact_metadata?.post_tokens ?? 0,
            sessionId: raw.session_id ?? '',
          };
        }
        return null;

      case 'assistant': {
        // SAFETY: the SDK's Anthropic `message` is passed through as the CLI message: its `text` and
        // `tool_use` blocks are the ones `CLIAssistantMessage` names (other block types, such as
        // `thinking`, ride along and are handled by type downstream).
        const rawMsg = (sdkMsg as any).message;
        return {
          type: 'assistant',
          message: rawMsg,
          parent_tool_use_id: sdkMsg.parent_tool_use_id,
        };
      }

      case 'user':
        return toUserMessage(sdkMsg);

      case 'rate_limit_event': {
        // SAFETY: `rate_limit_info` is passed through unchanged; the SDK's `rateLimitType` also has
        // `seven_day_overage_included`, which `CLIRateLimitInfo` does not list, and consumers
        // (the runtime's `agent-message-handler.ts`) forward it as a plain string.
        const r = sdkMsg as any;
        return {
          type: 'rate_limit',
          info: r.rate_limit_info,
          sessionId: r.session_id,
        };
      }

      case 'result': {
        const r = sdkMsg;
        const result = toResultMessage(r);
        // A turn result is not session completion while background agents
        // still run. Publishing it would complete the thread and cause the
        // runtime to discard the real final result as a duplicate.
        if (r.subtype === 'success' && !r.is_error && this.backgroundTasks.size > 0) {
          this.deferredResult = result;
          return null;
        }
        this.deferredResult = null;
        return result;
      }

      default:
        // stream_event, hook_*, etc. — skip
        return null;
    }
  }
}
