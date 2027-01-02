import { query } from '@anthropic-ai/claude-agent-sdk';
/**
 * SDKClaudeProcess — adapter that wraps @anthropic-ai/claude-agent-sdk query()
 * behind the IAgentProcess EventEmitter interface.
 *
 * Drop-in replacement for the former ClaudeProcess (CLI subprocess).
 * AgentRunner and AgentMessageHandler work unchanged.
 */
import type { SDKMessage, SDKUserMessage, Query } from '@anthropic-ai/claude-agent-sdk';
import { consumeAsync } from '@funny/shared/async';

import { createDebugLogger } from '../debug.js';
import { toAgentAccountInfo, toAgentPlanUsage } from './account-usage.js';
import { BackgroundTasks } from './background-tasks.js';
import { BaseAgentProcess } from './base-process.js';
import { claudeExecutableForStart } from './claude-executable.js';
import { ClaudeToolGate } from './claude-tool-gate.js';
import { toContextBreakdown } from './context-breakdown.js';
import type { IAgentProcess } from './interfaces.js';
import { createActivityTracker } from './live-activity.js';
import {
  continuesSession,
  isEmptySuccessResult,
  isSessionIdle,
  nullAfter,
  requireWorkingDirectory,
  toResultMessage,
  toUserMessage,
  type ResultMessage,
} from './sdk-claude-helpers.js';
import { claudeSdkOptions } from './sdk-claude-options.js';
import { createClaudeSpawn, readClaudeStderr } from './sdk-claude-spawn.js';
import { createStartupTracker } from './startup-progress.js';
import type { CLIMessage, ClaudeProcessOptions, PermissionDecision } from './types.js';

/**
 * SDKClaudeProcess — adapter that wraps @anthropic-ai/claude-agent-sdk query()
 * behind the IAgentProcess EventEmitter interface.
 *
 * Drop-in replacement for the former ClaudeProcess (CLI subprocess).
 * AgentRunner and AgentMessageHandler work unchanged.
 */

const dlog = createDebugLogger('sdk');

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

/** How much of the end of stderr a failed query's error shows, in characters. */
const STDERR_TAIL_CHARS = 2_000;

/** Bound on the wait for a failed child's stderr to close. */
const STDERR_CLOSE_TIMEOUT_MS = 1_000;

/** How long a steer waits for the CLI to confirm the interrupt (it answers in milliseconds). */
const INTERRUPT_TIMEOUT_MS = 5_000;

/**
 * Append a stderr chunk, keeping only the last {@link STDERR_TAIL_CHUNKS}.
 * Only the tail is read (to word a failed query's error), and a long-lived
 * CLI can print for hours.
 */
export function appendStderrTail(buffer: string[], chunk: string): void {
  buffer.push(chunk);
  if (buffer.length > STDERR_TAIL_CHUNKS) buffer.splice(0, buffer.length - STDERR_TAIL_CHUNKS);
}

/** The last {@link STDERR_TAIL_CHARS} of a text, from the start of a line when it has one. */
function tailOf(text: string): string {
  if (text.length <= STDERR_TAIL_CHARS) return text;
  // The runtime redacts whole secret values: half of one would get past it.
  const tail = text.slice(-STDERR_TAIL_CHARS);
  return `…${tail.slice(tail.indexOf('\n') + 1)}`;
}

/**
 * A failed query's error with the end of what Claude Code printed on stderr.
 * Added to the failure, never in its place: it may be only an earlier notice.
 */
function withStderrTail(failure: string, chunks: readonly string[]): string {
  const stderr = chunks.join('').trim();
  return stderr ? `${failure}\n\n**Provider stderr:** ${tailOf(stderr)}` : failure;
}

export class SDKClaudeProcess extends BaseAgentProcess {
  private activeQuery: Query | null = null;
  private stderrBuffer: string[] = [];
  /** Settles once the child's stderr is closed; at once when funny reads none. */
  private childStderr: Promise<null> = Promise.resolve(null);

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
  //    `session_state_changed: idle` signal (see trackInputLifetime). Its open
  //    turn can still be steered: the channel then stays open past the cut
  //    turn's result, until the redirected turn starts (see `cut`).
  private inputQueue: SDKUserMessage[] = [];
  private inputWaiters: Array<() => void> = [];
  private inputClosed = false;
  private readonly gate: ClaudeToolGate;
  private backgroundTasks = new BackgroundTasks();
  private taskAnnouncements: CLIMessage[] = [];
  private deferredResult: ResultMessage | null = null;
  private activity = createActivityTracker(); // agent:activity
  /** The CLI announced (`init`) the turn of the last prompt pushed. */
  private turnAnnounced = false;
  /**
   * A steer in progress, from the interrupt until the CLI announces the
   * redirected turn. The cut turn still ends with a `result` (an
   * `error_during_execution`), kept here: it is not the end of the run.
   */
  private cut: { pushed: boolean; result: SDKMessage | null } | null = null;

  // ── Empty resume result (see screenResumeResult) ───────────────
  private modelOutputSeen = false;
  private heldResumeResult: { result: ResultMessage; timer: ReturnType<typeof setTimeout> } | null =
    null;

  constructor(options: ClaudeProcessOptions) {
    super(options);
    this.gate = new ClaudeToolGate(options, (card) => this.emit('message', card));
    // Only steerable threads expose `sendPrompt`. Without it a follow-up falls
    // back to kill+respawn (the historical behavior); `steerPrompt` works on
    // the open turn of any thread.
    if (options.steerable) {
      // SAFETY: this class implements `IAgentProcess`, whose `sendPrompt` is an optional hook the
      // class does not declare; viewing `this` as the interface lets a steerable instance own it.
      (this as IAgentProcess).sendPrompt = this.steerableSendPrompt.bind(this);
    }
  }

  private get steerable(): boolean {
    return !!this.options.steerable;
  }

  // ── Overrides ──────────────────────────────────────────────────

  async kill(): Promise<void> {
    dlog.debug('kill() called', { hasActiveQuery: !!this.activeQuery });
    this.closeInput();
    this.gate.approvals.cancelAll();
    await super.kill();
    // close() forcefully ends the query, stopping all in-flight API calls
    // and preventing further messages from being yielded
    this.activeQuery?.close();
  }

  // ── Steering API ──────────────────────────────────────────────

  /**
   * Warm follow-up on the live session: push a new user message. If a turn is
   * in flight the SDK processes it next; if idle it starts immediately. No
   * interrupt — use this for non-steer follow-ups in steerable threads, the
   * only ones it is bound on.
   */
  private async steerableSendPrompt(prompt: string, images?: unknown[]): Promise<void> {
    if (!this.activeQuery || this.isAborted || this.hasExited) {
      throw new Error('claude-live-unavailable: no live session to continue');
    }
    // A call that waits for an answer would hold the turn, and this message with it.
    this.gate.approvals.cancelAll();
    this.turnAnnounced = false;
    this.pushInput(prompt, images);
  }

  /**
   * Steer the live turn: interrupt the in-flight turn, then inject `prompt` on
   * the same streaming session so the model redirects without a respawn. When
   * it rejects, the prompt was not sent.
   */
  override async steerPrompt(prompt: string, images?: unknown[]): Promise<void> {
    const live = this.activeQuery;
    if (!live || !this.canCutTurn()) {
      throw new Error('claude-live-unavailable: no live session to steer');
    }
    this.gate.approvals.cancelAll();
    const cut: NonNullable<typeof this.cut> = { pushed: false, result: null };
    this.cut = cut;
    // Cancel the in-flight turn FIRST. Pushing only after interrupt() succeeds
    // avoids a double-send if it throws and the caller delivers the prompt
    // another way. Bounded: without an answer the prompt still runs, after the turn.
    try {
      await nullAfter(
        live.interrupt().then(() => null),
        INTERRUPT_TIMEOUT_MS,
      );
      if (this.activeQuery !== live || this.isAborted) {
        throw new Error('claude-live-unavailable: the session ended while it was steered');
      }
    } catch (cause) {
      this.cut = null;
      this.publishCutResult(cut.result);
      throw cause;
    }
    cut.pushed = true;
    this.turnAnnounced = false;
    // The redirected turn ends the run with a result of its own.
    this.deferredResult = null;
    this.dropResumeResult();
    this.pushInput(prompt, images);
  }

  private canCutTurn(): boolean {
    if (this.isAborted || this.hasExited || this.inputClosed) return false;
    // Before `init`, and while another steer waits for it, whose result comes
    // next is not known.
    return this.turnAnnounced && !this.cut;
  }

  /**
   * Follow the turns of the session: note a turn's start, and keep the result
   * of a turn that a steer cut. Returns true for such a result.
   */
  private screenCutTurn(sdkMsg: SDKMessage): boolean {
    if (sdkMsg.type === 'system' && 'subtype' in sdkMsg && sdkMsg.subtype === 'init') {
      this.turnAnnounced = true;
      if (this.cut?.pushed) this.cut = null;
      return false;
    }
    if (sdkMsg.type !== 'result' || !this.cut || this.cut.result) return false;
    dlog.info('Turn cut by a steer', { subtype: sdkMsg.subtype });
    this.cut.result = sdkMsg;
    return true;
  }

  /** The steer failed after its turn had ended: that result was the run's end. */
  private publishCutResult(result: SDKMessage | null): void {
    if (!result || this.isAborted) return;
    this.trackInputLifetime(result);
    this.publish(result);
  }

  /** Hand an SDK message on as funny's own, when it has an equivalent. */
  private publish(sdkMsg: SDKMessage): void {
    const cliMsg = this.translateMessage(sdkMsg);
    if (cliMsg) {
      dlog.debug('Translated to CLIMessage', {
        type: cliMsg.type,
        subtype: cliMsg.type === 'result' ? cliMsg.subtype : undefined,
        isError: cliMsg.type === 'result' ? cliMsg.is_error : undefined,
        contentBlocks: cliMsg.type === 'assistant' ? cliMsg.message.content.length : undefined,
        toolUseBlocks:
          cliMsg.type === 'assistant'
            ? cliMsg.message.content
                .filter((b: any) => b.type === 'tool_use')
                .map((b: any) => b.name)
            : undefined,
      });
      this.emit('message', cliMsg);
    }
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

    dlog.info('runProcess options check', {
      hasSystemPrefix: !!this.options.systemPrefix,
      systemPrefixLength: this.options.systemPrefix?.length ?? 0,
      systemPrefixPreview: this.options.systemPrefix?.slice(0, 120) ?? 'none',
      disallowedTools: this.options.disallowedTools?.join(', ') ?? 'none',
      permissionMode: this.options.permissionMode ?? 'none',
    });

    requireWorkingDirectory(this.options);

    // Before `query()`: a missing or too-old executable fails the start with
    // an error the thread shows, and nothing is spawned.
    const cli = claudeExecutableForStart({
      model: this.options.model,
      readOnly: this.options.readOnly,
    });
    if (cli.isErr()) throw cli.error;
    const sdkOptions = await claudeSdkOptions(this.options, {
      executablePath: cli.value.path,
      abortController: this.abortController,
      gate: this.gate,
      preToolUse: this.preToolUseHook.bind(this),
      spawn: createClaudeSpawn(this.options.env, (stderr) => {
        this.childStderr = readClaudeStderr(stderr, (text) =>
          appendStderrTail(this.stderrBuffer, text),
        );
      }),
      onSdkStderr: (data) => {
        const trimmed = data.trimEnd();
        // Notices too, not only failures: a failed query logs its own error below.
        dlog.warn('process stderr', { output: trimmed });
        appendStderrTail(this.stderrBuffer, trimmed);
      },
    });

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
          // After that wait, during which a steer may have started.
          if (this.screenCutTurn(sdkMsg)) return;
          this.trackInputLifetime(sdkMsg);
          for (const announcement of this.takeTaskAnnouncements()) {
            this.emit('message', announcement);
          }

          if (this.handleSyntheticError(sdkMsg)) return;
          startup.next(sdkMsg);

          this.publish(sdkMsg);
        },
        { signal: this.abortController.signal },
      );
      dlog.info('SDK query loop finished', { msgCount, aborted: this.isAborted });
    } catch (err) {
      await this.reportQueryError(String(err), err instanceof Error && err.name === 'AbortError');
    } finally {
      this.activeQuery = null;
      // Nothing followed a held empty resume result: it was the real end.
      this.releaseResumeResult();
      this.finalize();
    }
  }

  /** Emits the failure that ended the query, unless the user stopped it (`cancelled`: the SDK says so). */
  private async reportQueryError(failure: string, cancelled: boolean): Promise<void> {
    const wasStopped = () => cancelled || this.isAborted;
    // The SDK fails the query at the child's exit, which can come before the
    // last of its stderr. Bounded: a process it left behind can hold the stream.
    if (!wasStopped()) await nullAfter(this.childStderr, STDERR_CLOSE_TIMEOUT_MS);
    if (wasStopped()) {
      dlog.debug('Query cancelled (AbortError)', { aborted: this.isAborted });
      return;
    }
    const errorMsg = withStderrTail(failure, this.stderrBuffer);
    dlog.error('Query error', { error: errorMsg.slice(0, 300) });
    this.emit('error', new Error(errorMsg));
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
    if (this.inputClosed || this.steerable || this.cut || this.backgroundTasks.size > 0) return;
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

  private preToolUseHook(
    input: any,
    toolUseID: string | undefined,
    { signal }: { signal: AbortSignal },
  ): Promise<any> {
    return this.gate.decide(input, toolUseID, signal);
  }

  /** Answer a live permission card; false when the request is no longer pending. */
  // fallow-ignore-next-line unused-class-member -- called through IAgentProcess by the orchestrator
  async respondToPermission(requestId: string, decision: PermissionDecision): Promise<boolean> {
    return this.gate.approvals.respond(requestId, decision);
  }

  // fallow-ignore-next-line unused-class-member -- called through IAgentProcess by the orchestrator
  getPendingPermission(requestId: string) {
    return this.gate.approvals.get(requestId);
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
