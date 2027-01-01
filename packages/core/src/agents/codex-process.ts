/**
 * CodexProcess — Codex through `codex app-server`, the two-way surface of the
 * Codex CLI.
 *
 * It replaced `@openai/codex-sdk`, whose `codex exec` only streams events out:
 * Codex could neither ask the user a question nor ask for an approval. Over
 * the app server it does both, mid-turn, and funny answers on the live
 * connection:
 *
 * - a question (`item/tool/requestUserInput`) shows as the `AskUserQuestion`
 *   card; the answer the card sends back as a follow-up (`sendPrompt`) answers
 *   the request instead of starting a turn;
 * - an approval (`item/commandExecution/requestApproval`,
 *   `item/fileChange/requestApproval`) is answered by a saved rule, or shows
 *   as a structured permission card answered with `respondToPermission`.
 *
 * One app-server process lives as long as this process; every prompt is a
 * `turn/start` on the same Codex thread.
 */
import { randomUUID } from 'crypto';
import { rm } from 'fs/promises';

import { waitFor } from '@funny/shared/async';
import { CODEX_COMMAND_NAMES, parseCodexCommand } from '@funny/shared/codex-commands';
import {
  definedJsonFields,
  type JsonObject,
  type JsonValue as WireValue,
} from '@funny/shared/json';
import { buildChildEnv } from '@funny/shared/lib/child-env';
import { z } from 'zod';

import { createDebugLogger } from '../debug.js';
import { BaseAgentProcess, type ResultSubtype } from './base-process.js';
import {
  CodexAppServer,
  type CodexNotification,
  type CodexRpcParams,
  type CodexServerRequest,
  type JsonValue,
} from './codex-app-server.js';
import { runCodexCommand } from './codex-commands.js';
import { codexConfigOverrides, codexThreadSandbox, normalizeEffort } from './codex-config.js';
import { CodexFileChangeTracker } from './codex-file-diffs.js';
import { buildCodexInput } from './codex-input.js';
import {
  answersFromText,
  approvalCard,
  approvalDecision,
  askUserQuestionInput,
  parseUserInputRequest,
  planToTodoItem,
  toCodexItem,
  type CodexApproval,
  type CodexItem,
  type CodexUserInputRequest,
} from './codex-items.js';
import { codexMcpSettings } from './codex-mcp.js';
import { gitMetadataDirectories, gitWritePaths } from './git-metadata.js';
import type { CLIAssistantMessage, CLIMessage, PermissionDecision } from './types.js';

/** The `tool_use` half of a tool pair, as the CLI protocol carries it: `input` is forwarded as-is. */
type CodexToolUse = Pick<
  Extract<CLIAssistantMessage['message']['content'][number], { type: 'tool_use' }>,
  'name' | 'input'
>;

const dlog = createDebugLogger('codex');
/** Streamed text is published at most this often per message (each is a DB write). */
const STREAM_PUBLISH_INTERVAL_MS = 100;
/** How long a stopped turn may take to report itself interrupted. */
const INTERRUPT_GRACE_MS = 10_000;
/** `thread/start` loads MCP servers and the rollout; give it more than a plain request. */
const THREAD_START_TIMEOUT_MS = 120_000;

const CODEX_TOOLS = [
  'read_file',
  'write_file',
  'apply_patch',
  'list_directory',
  'glob',
  'grep',
  'run_shell_command',
  'web_fetch',
];

const threadResponseSchema = z.object({ thread: z.object({ id: z.string() }).passthrough() });
const turnStartResponseSchema = z.object({ turn: z.object({ id: z.string() }).passthrough() });
const turnSchema = z
  .object({
    id: z.string(),
    status: z.string(),
    error: z.object({ message: z.string() }).passthrough().nullish(),
  })
  .passthrough();
type CodexTurn = z.infer<typeof turnSchema>;
const deltaSchema = z.object({ itemId: z.string(), delta: z.string() }).passthrough();
const tokenUsageSchema = z
  .object({
    tokenUsage: z
      .object({
        last: z
          .object({
            inputTokens: z.number(),
            cachedInputTokens: z.number(),
            outputTokens: z.number(),
          })
          .passthrough(),
        modelContextWindow: z.number().nullish(),
      })
      .passthrough(),
  })
  .passthrough();

interface PendingQuestion {
  request: CodexUserInputRequest;
  toolUseId: string;
  resolve: (answer: JsonValue) => void;
  reject: (error: Error) => void;
}

interface PendingApproval {
  card: CodexApproval;
  resolve: (decision: string) => void;
}

export class CodexProcess extends BaseAgentProcess {
  private server: CodexAppServer | null = null;
  private threadId: string | null = null;
  private activeTurnId: string | null = null;
  private activeTurnAbort: AbortController | null = null;
  /** Resolves the turn in flight when its `turn/completed` arrives. */
  private turnWaiter: {
    resolve: (turn: CodexTurn) => void;
    reject: (cause: unknown) => void;
  } | null = null;
  /** Notifications are handled one at a time, in order (file diffs are async). */
  private eventChain: Promise<void> = Promise.resolve();
  /** A command (`/review`, `/compact`) reads its own turn; its items are not cards. */
  private runningCommand = false;
  private pendingQuestion: PendingQuestion | null = null;
  private pendingApprovals = new Map<string, PendingApproval>();
  /** The changes of each file-change item Codex started, for its approval card. */
  private startedFileChanges = new Map<string, Array<{ path: string; kind: string }>>();
  private numTurns = 0;
  private totalCost = 0;
  private initEmitted = false;
  private planUpdates = 0;
  /** Last text published for each in-flight agent message. */
  private agentMessageTextByItemId = new Map<string, string>();
  /** Text streamed so far (`item/agentMessage/delta`) for each agent message. */
  private agentMessageDeltas = new Map<string, string>();
  /** When each streaming agent message was last published, and its pending publish. */
  private streamPublishedAt = new Map<string, number>();
  private streamTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Pre-turn snapshots and created-file patches, for the Edit cards' diffs. */
  private readonly fileChanges = new CodexFileChangeTracker(this.options.cwd);
  /**
   * Per-turn token that namespaces Codex item IDs. The runtime preserves its
   * CLI→DB message map across turns and sessions (to dedup Claude `--resume`
   * replays), so an item ID Codex reuses on a later turn would collide with
   * an earlier turn's DB row and overwrite it. Scoping every emitted ID by
   * this per-turn token keeps IDs stable across a single item's incremental
   * updates while making them globally unique across turns.
   */
  private turnToken = randomUUID();
  /**
   * Settles once the Codex thread is ready and the first prompt is queued: a
   * follow-up that arrives while the app server is still starting waits for
   * it (and a failed start fails it, so the orchestrator respawns).
   */
  private readonly markStarted = Promise.withResolvers<void>();
  private readonly started = startedPromise(this.markStarted.promise);

  /**
   * A follow-up. While Codex waits on a question, it is the answer (the
   * question card sends its answer this way) and starts no turn. While Codex
   * waits on an approval, the user moved on: the approval is declined.
   */
  // fallow-ignore-next-line unused-class-member -- called through IAgentProcess by the orchestrator
  async sendPrompt(prompt: string, images?: unknown[]): Promise<void> {
    await this.started;
    if (this.answerPendingQuestion(prompt)) return;
    this.declinePendingApprovals();
    return this.enqueuePrompt(prompt, images);
  }

  async steerPrompt(prompt: string, images?: unknown[]): Promise<void> {
    await this.started;
    if (this.answerPendingQuestion(prompt)) return;
    this.declinePendingApprovals();
    this.activeTurnAbort?.abort();
    return this.enqueuePrompt(prompt, images);
  }

  async kill(): Promise<void> {
    this.markStarted.reject(new Error('Agent process has exited'));
    this.declinePendingApprovals();
    this.pendingQuestion?.reject(new Error('The thread was stopped.'));
    this.pendingQuestion = null;
    this.activeTurnAbort?.abort();
    await super.kill();
  }

  /** Answer a live approval card; false when the request is no longer pending. */
  // fallow-ignore-next-line unused-class-member -- called through IAgentProcess by the orchestrator
  async respondToPermission(requestId: string, decision: PermissionDecision): Promise<boolean> {
    const pending = this.pendingApprovals.get(requestId);
    if (!pending) return false;
    this.pendingApprovals.delete(requestId);
    pending.resolve(approvalDecision(decision));
    return true;
  }

  // fallow-ignore-next-line unused-class-member -- called through IAgentProcess by the orchestrator
  getPendingPermission(requestId: string): { toolName: string; toolInput?: string } | undefined {
    const pending = this.pendingApprovals.get(requestId);
    return pending
      ? { toolName: pending.card.toolName, toolInput: pending.card.toolInput }
      : undefined;
  }

  protected async runProcess(): Promise<void> {
    const permissionMode = this.options.originalPermissionMode ?? this.options.permissionMode;
    // Funny's HTTP MCP servers (e.g. `funny_browser`); tokens ride in the env.
    const mcp = codexMcpSettings(this.options.mcpServers, permissionMode);
    const env: NodeJS.ProcessEnv = { ...buildChildEnv(this.options.env), ...mcp.env };
    const apiKey = this.options.env?.OPENAI_API_KEY;
    if (apiKey) env.CODEX_API_KEY = apiKey;

    const { cwd, networkPolicy } = this.options;
    const git = networkPolicy ? gitWritePaths(cwd, await gitMetadataDirectories(cwd)) : undefined;
    const server = new CodexAppServer({
      cwd: this.options.cwd,
      env,
      signal: this.abortController.signal,
      configOverrides: codexConfigOverrides(this.options, mcp.config, git),
      onRequest: (request) => this.onServerRequest(request),
      executable: this.serverExecutable(),
    });
    this.server = server;
    const unsubscribe = server.subscribe((event) => this.onNotification(event));
    try {
      await server.initialize();
      const thread = await server.request(
        this.options.sessionId ? 'thread/resume' : 'thread/start',
        await this.threadParams(permissionMode),
        threadResponseSchema,
        THREAD_START_TIMEOUT_MS,
      );
      this.threadId = thread.thread.id;
      this.emitInitOnce(thread.thread.id);
      dlog.info('Codex thread ready', {
        threadId: thread.thread.id,
        resumed: !!this.options.sessionId,
        model: this.options.model,
        permissionMode,
        effort: this.options.effort ?? 'default',
      });

      await this.enqueuePrompt(this.options.prompt, this.options.images);
      // After the first prompt is queued, so a follow-up runs after it.
      this.markStarted.resolve();
      await this.awaitShutdown();
    } catch (err) {
      const failure = withServerStderr(err, server);
      this.markStarted.reject(failure);
      if (!this.isAborted) throw failure;
    } finally {
      unsubscribe();
      server.close();
    }
    this.finalize();
  }

  /** The program to run as the app server; undefined runs the resolved Codex binary. Tests override it. */
  protected serverExecutable(): { path: string; args?: string[] } | undefined {
    return undefined;
  }

  /** `thread/start` / `thread/resume` params: directory, model, sandbox, effort, instructions. */
  private async threadParams(permissionMode: string | undefined): Promise<CodexRpcParams> {
    const sandbox = codexThreadSandbox(this.options, permissionMode);
    const roots =
      sandbox?.sandboxMode === 'workspace-write'
        ? await gitMetadataDirectories(this.options.cwd)
        : [];
    return definedJsonFields({
      threadId: this.options.sessionId,
      cwd: this.options.cwd,
      model: this.options.model,
      // A read-only agent's permission profile (`default_permissions`) holds
      // it; a sandbox here would make Codex ignore the profile.
      sandbox: sandbox?.sandboxMode,
      approvalPolicy: sandbox?.approvalPolicy,
      // Approvals go to funny (saved rules, then the card). Codex 0.180 gives a
      // workspace-write thread that names no reviewer to its automatic one.
      approvalsReviewer: 'user',
      // funny's system prefix ([PROJECT SECRETS], [PREVIEWABLE ASSETS], project
      // instructions), as Claude gets it appended to its system prompt.
      developerInstructions: this.options.systemPrefix || undefined,
      config: definedJsonFields({
        model_reasoning_effort: normalizeEffort(this.options.effort),
        sandbox_workspace_write:
          sandbox?.sandboxMode === 'workspace-write'
            ? { network_access: sandbox.networkAccessEnabled ?? false, writable_roots: roots }
            : undefined,
      }),
    });
  }

  protected async runOnePrompt(prompt: string, images?: unknown[]): Promise<void> {
    const server = this.server;
    const threadId = this.threadId;
    if (!server || !threadId) throw new Error('Codex thread not initialized');

    const startTime = Date.now();
    const turnAbort = new AbortController();
    this.activeTurnAbort = turnAbort;

    // Fresh token per turn so this turn's item IDs never collide with a
    // previous turn's (Codex reuses item IDs across turns).
    await this.beginTurn();

    const cleanupDirs: string[] = [];
    let outcome: TurnOutcome;
    try {
      const text = await this.runPrompt(server, threadId, prompt, images, {
        cleanupDirs,
        signal: turnAbort.signal,
      });
      outcome = { text, subtype: 'success', errors: [] };
    } catch (err) {
      // A failed turn still reports the text Codex wrote before failing.
      outcome = { text: this.lastAgentText, ...this.failureOf(err, server, turnAbort.signal) };
    } finally {
      this.activeTurnAbort = null;
      this.activeTurnId = null;
      this.turnWaiter = null;
      await Promise.all(cleanupDirs.map((dir) => rm(dir, { recursive: true, force: true })));
    }

    this.numTurns++;
    this.emitResult({
      sessionId: threadId,
      subtype: outcome.subtype,
      startTime,
      numTurns: this.numTurns,
      totalCost: this.totalCost,
      result: outcome.text || undefined,
      errors: outcome.errors.length ? outcome.errors : undefined,
    });
  }

  /** Run one prompt (a slash command or a model turn); the text it ends with. */
  private async runPrompt(
    server: CodexAppServer,
    threadId: string,
    prompt: string,
    images: unknown[] | undefined,
    turn: { cleanupDirs: string[]; signal: AbortSignal },
  ): Promise<string> {
    const command = parseCodexCommand(prompt);
    if (command && images?.length)
      throw new Error('Send attachments separately from Codex commands.');
    if (command && command.name !== 'init') {
      const text = await this.runCommand(server, threadId, command.name, command.args);
      await this.emitItemUpdate({ type: 'agent_message', id: 'command', text }, true);
      return text;
    }
    const text =
      command?.name === 'init'
        ? `Inspect this repository and create or update AGENTS.md with concise, accurate guidance for coding agents. ${command.args}`
        : prompt;
    const input = await buildCodexInput(text, images, turn.cleanupDirs);
    const result = await this.runTurn(server, threadId, input, turn.signal);
    if (result.status === 'failed') throw new Error(result.error?.message ?? 'Codex turn failed');
    if (result.status === 'interrupted' && !this.isAborted) throw new TurnInterrupted();
    return this.lastAgentText;
  }

  /**
   * How a turn that threw ends: a stop or a steer is a cancellation (no error
   * card), anything else an error shown as a card, with the server's stderr.
   */
  private failureOf(
    cause: unknown,
    server: CodexAppServer,
    signal: AbortSignal,
  ): Pick<TurnOutcome, 'subtype' | 'errors'> {
    if (this.isAborted) return { subtype: 'success', errors: [] };
    if (cause instanceof TurnInterrupted || signal.aborted)
      return { subtype: 'error_during_execution', errors: ['Turn cancelled'] };
    const message = this.extractErrorMessage(withServerStderr(cause, server));
    this.emitErrorToolCall(message);
    return { subtype: 'error_during_execution', errors: [message] };
  }

  /** The final agent message of the turn in flight. */
  private lastAgentText = '';

  /**
   * Start a turn and wait for its `turn/completed`, after every notification
   * before it has been turned into cards. Stopping it sends `turn/interrupt`
   * and waits a moment for Codex to report the turn interrupted.
   */
  private async runTurn(
    server: CodexAppServer,
    threadId: string,
    input: JsonValue[],
    signal: AbortSignal,
  ): Promise<CodexTurn> {
    this.lastAgentText = '';
    const completed = new Promise<CodexTurn>((resolve, reject) => {
      this.turnWaiter = { resolve, reject };
    });
    // Rejections reach the caller through the race below.
    completed.catch(() => {});
    const started = await server.request(
      'turn/start',
      { threadId, input },
      turnStartResponseSchema,
    );
    this.activeTurnId = started.turn.id;

    const interrupted = waitFor<CodexTurn | null>((resolve) => {
      const onAbort = () => {
        const turnId = this.activeTurnId;
        if (turnId)
          server.request('turn/interrupt', { threadId, turnId }, z.unknown()).catch((err) => {
            // Killing the thread closes the connection first; only a steer's failure matters.
            if (!this.isAborted) dlog.warn('turn/interrupt failed', { error: String(err) });
          });
        setTimeout(() => resolve(null), INTERRUPT_GRACE_MS).unref?.();
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
      return () => signal.removeEventListener('abort', onAbort);
    }, {});
    const turn = await Promise.race([completed, interrupted.then((t) => t ?? completed)]);
    return turn;
  }

  // ── Notifications ───────────────────────────────────────────────

  private onNotification(event: CodexNotification): void {
    if (event.method === 'connection/error') {
      this.turnWaiter?.reject(
        this.server?.closedWith ?? new Error('Codex App Server connection closed'),
      );
      return;
    }
    if (this.isOtherThread(event.params)) return;
    // Recorded at once: an approval request for the item can arrive before
    // the chain reaches its `item/started`.
    if (event.method === 'item/started') this.recordStartedFileChange(event.params);
    this.enqueueEvent(() => this.handleNotification(event));
  }

  /** A notification about another thread (a sub-agent's) is not one of this thread's cards. */
  private isOtherThread(params: JsonObject): boolean {
    const { threadId } = params;
    return !!this.threadId && threadId !== undefined && threadId !== this.threadId;
  }

  private recordStartedFileChange(params: JsonObject): void {
    const item = toCodexItem(params.item);
    if (item?.type === 'file_change') this.startedFileChanges.set(item.id, item.changes);
  }

  private enqueueEvent(work: () => Promise<void> | void): Promise<void> {
    const next = this.eventChain.then(work).catch((err) => {
      dlog.warn('Codex notification failed', { error: String(err).slice(0, 300) });
    });
    this.eventChain = next;
    return next;
  }

  /** The notifications that become cards, by method. */
  private readonly notificationHandlers = new Map<
    string,
    (params: JsonObject) => Promise<void> | void
  >([
    ['item/started', (params) => this.onItemStarted(params)],
    ['item/completed', (params) => this.onItemCompleted(params)],
    ['item/agentMessage/delta', (params) => this.onAgentMessageDelta(params)],
    ['turn/plan/updated', (params) => this.onPlanUpdated(params)],
    ['thread/tokenUsage/updated', (params) => this.onTokenUsage(params)],
  ]);

  /** Turn one server notification into funny messages. */
  private async handleNotification(event: CodexNotification): Promise<void> {
    if (event.method === 'turn/completed') {
      this.onTurnCompleted(event.params);
      return;
    }
    // A command's own turn (`/review`, `/compact`) shows no cards.
    if (this.runningCommand) return;
    await this.notificationHandlers.get(event.method)?.(event.params);
  }

  private onTurnCompleted(params: JsonObject): void {
    const turn = turnSchema.safeParse(params.turn);
    if (!turn.success) return;
    if (this.activeTurnId && turn.data.id !== this.activeTurnId) return;
    this.turnWaiter?.resolve(turn.data);
  }

  private async onItemStarted(params: JsonObject): Promise<void> {
    const item = toCodexItem(params.item);
    if (item) await this.emitItemUpdate(item, false);
  }

  private async onItemCompleted(params: JsonObject): Promise<void> {
    const item = toCodexItem(params.item);
    if (!item) return;
    if (item.type === 'agent_message') this.endStreamedText(item.id);
    if (item.type === 'file_change') this.startedFileChanges.delete(item.id);
    const text = await this.emitItemUpdate(item, true);
    if (text) this.lastAgentText = text;
  }

  private async onAgentMessageDelta(params: JsonObject): Promise<void> {
    const delta = deltaSchema.safeParse(params);
    if (!delta.success) return;
    const itemId = delta.data.itemId;
    const text = (this.agentMessageDeltas.get(itemId) ?? '') + delta.data.delta;
    this.agentMessageDeltas.set(itemId, text);
    await this.publishStreamedText(itemId);
  }

  private async onPlanUpdated(params: JsonObject): Promise<void> {
    const item = planToTodoItem(`plan-${++this.planUpdates}`, params.plan);
    if (item) await this.emitItemUpdate(item, true);
  }

  /**
   * `last` is the latest model request: what the context window holds now.
   * (`total` sums the whole thread and would overfill the ring.)
   */
  private onTokenUsage(params: JsonObject): void {
    const usage = tokenUsageSchema.safeParse(params);
    // A resumed thread reports its last usage before `thread/resume` answers.
    if (!usage.success || !this.threadId) return;
    this.emitInitOnce(this.threadId);
    const { last, modelContextWindow } = usage.data.tokenUsage;
    this.emitContextUsageMessage({
      inputTokens: Math.max(0, last.inputTokens - last.cachedInputTokens),
      cacheReadTokens: last.cachedInputTokens,
      outputTokens: last.outputTokens,
      maxTokens: modelContextWindow ?? undefined,
    });
  }

  /**
   * Publish an agent message's streamed text at most every
   * `STREAM_PUBLISH_INTERVAL_MS`: Codex streams a delta per token, and each
   * publish is a database write in the runtime. A delta that comes too soon
   * schedules one trailing publish, so a pause in the stream never leaves
   * text unshown; the completed item carries the final text.
   */
  private async publishStreamedText(itemId: string): Promise<void> {
    const elapsed = Date.now() - (this.streamPublishedAt.get(itemId) ?? 0);
    if (elapsed < STREAM_PUBLISH_INTERVAL_MS) {
      if (!this.streamTimers.has(itemId)) {
        const timer = setTimeout(() => {
          this.streamTimers.delete(itemId);
          void this.enqueueEvent(() => this.publishStreamedText(itemId));
        }, STREAM_PUBLISH_INTERVAL_MS - elapsed);
        timer.unref?.();
        this.streamTimers.set(itemId, timer);
      }
      return;
    }
    const text = this.agentMessageDeltas.get(itemId);
    if (text === undefined) return;
    this.streamPublishedAt.set(itemId, Date.now());
    await this.emitItemUpdate({ type: 'agent_message', id: itemId, text }, false);
  }

  private endStreamedText(itemId: string): void {
    clearTimeout(this.streamTimers.get(itemId));
    this.streamTimers.delete(itemId);
    this.streamPublishedAt.delete(itemId);
    this.agentMessageDeltas.delete(itemId);
  }

  // ── Server requests ─────────────────────────────────────────────

  private async onServerRequest(request: CodexServerRequest): Promise<JsonValue> {
    switch (request.method) {
      case 'item/tool/requestUserInput':
        return this.askUser(request.params);
      case 'item/commandExecution/requestApproval':
      case 'item/fileChange/requestApproval':
        return { decision: await this.requestApproval(request.method, request.params) };
      case 'mcpServer/elicitation/request':
        // MCP elicitations have no card in funny yet.
        return { action: 'decline', content: null, _meta: null };
      default:
        throw new Error(`funny does not answer ${request.method}`);
    }
  }

  /**
   * Show Codex's questions as the `AskUserQuestion` card and wait for the
   * answer, which arrives as a follow-up (`sendPrompt`).
   */
  private async askUser(params: JsonObject): Promise<JsonValue> {
    const request = parseUserInputRequest(params);
    if (!request) throw new Error('Unreadable question request');
    const toolUseId = this.scopedId(request.itemId);
    // Pending before the card shows: an answer can follow the card at once.
    const answer = new Promise<JsonValue>((resolve, reject) => {
      this.pendingQuestion = { request, toolUseId, resolve, reject };
    });
    // After the items before it, so the card shows in order.
    await this.enqueueEvent(() => {
      this.emit('message', {
        type: 'assistant',
        message: {
          id: randomUUID(),
          content: [
            {
              type: 'tool_use',
              id: toolUseId,
              name: 'AskUserQuestion',
              input: askUserQuestionInput(request),
            },
          ],
        },
      } satisfies CLIMessage);
    });
    return answer;
  }

  /** Answer the question Codex waits on with the user's text; false when none waits. */
  private answerPendingQuestion(text: string): boolean {
    const pending = this.pendingQuestion;
    if (!pending) return false;
    this.pendingQuestion = null;
    this.emit('message', {
      type: 'user',
      message: {
        content: [{ type: 'tool_result', tool_use_id: pending.toolUseId, content: text }],
      },
    } satisfies CLIMessage);
    pending.resolve({ answers: answersFromText(pending.request, text) });
    return true;
  }

  /**
   * Decide an approval: a saved rule first, otherwise a structured
   * permission card the user answers on this live process.
   */
  private async requestApproval(method: string, params: JsonObject): Promise<string> {
    const card = approvalCard(method, params, (itemId) => this.startedFileChanges.get(itemId));
    if (!card) return 'decline';
    if (this.options.permissionRuleLookup) {
      try {
        const match = await this.options.permissionRuleLookup({
          toolName: card.toolName,
          toolInput: card.toolInput,
        });
        if (match?.decision === 'allow') return 'accept';
        if (match?.decision === 'deny') return 'decline';
      } catch (err) {
        dlog.warn('permissionRuleLookup failed; asking the user', { error: String(err) });
      }
    }
    const requestId = randomUUID();
    const decision = new Promise<string>((resolve) => {
      this.pendingApprovals.set(requestId, { card, resolve });
    });
    await this.enqueueEvent(() => {
      this.emit('message', {
        type: 'permission_request',
        requestId,
        toolCallId: this.scopedId(card.itemId),
        toolName: card.toolName,
        toolInput: card.toolInput,
        canAlwaysAllow: true,
        canDeny: true,
        transport: 'codex-acp',
      } satisfies CLIMessage);
    });
    return decision;
  }

  private declinePendingApprovals(): void {
    for (const pending of this.pendingApprovals.values()) pending.resolve('decline');
    this.pendingApprovals.clear();
  }

  /** Run a slash command on the live connection; its own turn shows no cards. */
  private async runCommand(
    server: CodexAppServer,
    threadId: string,
    name: string,
    args: string,
  ): Promise<string> {
    const result = await runCodexCommand(
      {
        server,
        threadId,
        options: this.options,
        hasHistory: this.numTurns > 0 || !!this.options.sessionId,
        runOperation: async (run) => {
          this.runningCommand = true;
          try {
            return await run();
          } finally {
            await this.eventChain;
            this.runningCommand = false;
          }
        },
      },
      name,
      args,
    );
    if (result.compacted) {
      this.emit('message', {
        type: 'compact_boundary',
        trigger: 'manual',
        preTokens: 0,
        postTokens: 0,
        sessionId: threadId,
      } satisfies CLIMessage);
    }
    return result.output;
  }

  // ── Cards ───────────────────────────────────────────────────────

  private emitInitOnce(sessionId: string): void {
    if (this.initEmitted) return;
    this.initEmitted = true;
    this.emitInit(
      sessionId,
      CODEX_TOOLS,
      this.options.model ?? 'codex',
      this.options.cwd,
      CODEX_COMMAND_NAMES,
    );
  }

  /**
   * Map Codex items onto Funny's message protocol.
   *
   * Agent messages are published as their text streams in, under one stable
   * ID, so the runtime updates one message instead of inserting the whole
   * reply at the end. Tool and reasoning cards are completion-only because
   * their UI needs a terminal payload.
   */
  private async emitItemUpdate(item: CodexItem, completed: boolean): Promise<string | null> {
    if (this.threadId) this.emitInitOnce(this.threadId);

    switch (item.type) {
      case 'agent_message':
        if (!item.text.trim()) return null;
        // The completed item repeats the streamed text. Re-emitting that
        // unchanged payload can race with a following item in the runtime, so
        // publish only actual changes while retaining the item ID.
        if (this.agentMessageTextByItemId.get(item.id) !== item.text) {
          this.agentMessageTextByItemId.set(item.id, item.text);
          this.emit('message', {
            type: 'assistant',
            hasStableMessageId: true,
            message: {
              id: this.scopedId(item.id),
              content: [{ type: 'text', text: item.text }],
            },
          } satisfies CLIMessage);
        }
        if (completed) this.agentMessageTextByItemId.delete(item.id);
        return completed ? item.text : null;

      case 'reasoning':
        if (!completed || !item.text.trim()) return null;
        this.emitToolPair({ name: 'Think', input: { content: item.text } }, item.text, item.id);
        return null;

      case 'command_execution':
        if (!completed) return null;
        this.emitToolPair(
          { name: 'Bash', input: { command: item.command } },
          item.aggregated_output || `Command ${item.status}`,
          item.id,
          item.status === 'failed',
        );
        return null;

      case 'file_change':
        if (!completed) return null;
        // Capture the patch immediately: later Git requests can be empty after
        // another edit or a commit, which otherwise leaves this historical
        // Edit card with no content.
        this.emitToolPair(
          { name: 'Edit', input: { changes: await this.fileChanges.capture(item.changes) } },
          item.status,
          item.id,
          item.status === 'failed',
        );
        return null;

      case 'mcp_tool_call':
        if (!completed) return null;
        this.emitToolPair(
          { name: `mcp__${item.server}__${item.tool}`, input: item.arguments },
          stringifyToolOutput(item.result ?? item.error ?? item.status),
          item.id,
          item.status === 'failed',
        );
        return null;

      case 'web_search':
        if (!completed) return null;
        this.emitToolPair({ name: 'WebSearch', input: { query: item.query } }, item.query, item.id);
        return null;

      case 'todo_list': {
        if (!completed) return null;
        // The UI and persisted TodoWrite cards use `{ content, status }`.
        const todos = item.items.map((todo) => ({ content: todo.text, status: todo.status }));
        this.emitToolPair(
          { name: 'TodoWrite', input: { todos } },
          stringifyToolOutput(todos),
          item.id,
        );
        return null;
      }

      case 'error':
        if (!completed) return null;
        this.emitErrorToolCall(item.message);
        return null;
    }
  }

  /** Start a fresh turn: rotate the ID namespace and drop per-item text state. */
  private async beginTurn(): Promise<void> {
    this.turnToken = randomUUID();
    this.lastAgentText = '';
    this.agentMessageTextByItemId.clear();
    for (const itemId of [...this.agentMessageDeltas.keys()]) this.endStreamedText(itemId);
    await this.fileChanges.snapshotChangedFiles();
  }

  /**
   * Namespace a Codex item ID by the current turn so IDs Codex reuses across
   * turns stay globally unique in the runtime's persistent CLI→DB message
   * map, while remaining stable within a turn.
   */
  private scopedId(itemId: string): string {
    return `${this.turnToken}:${itemId}`;
  }

  private emitToolPair(
    { name, input }: CodexToolUse,
    output: string,
    itemId?: string,
    isError = false,
  ): void {
    const toolUseId = itemId ? this.scopedId(itemId) : randomUUID();
    this.emit('message', {
      type: 'assistant',
      message: {
        id: randomUUID(),
        content: [{ type: 'tool_use', id: toolUseId, name, input }],
      },
    } satisfies CLIMessage);
    this.emit('message', {
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: toolUseId,
            content: output,
            is_error: isError ? true : undefined,
          },
        ],
      },
    } satisfies CLIMessage);
  }
}

/** How a turn ended: the text it produced, and whether it failed and why. */
interface TurnOutcome {
  text: string;
  subtype: ResultSubtype;
  errors: string[];
}

/**
 * The start promise follow-ups wait on. A failed start nobody waits on is
 * reported by runProcess, not as an unhandled rejection.
 */
function startedPromise(promise: Promise<void>): Promise<void> {
  promise.catch(() => {});
  return promise;
}

/** A turn stopped by a steer, not by the thread being killed. */
class TurnInterrupted extends Error {
  constructor() {
    super('Turn cancelled');
  }
}

/** An error with the server's last stderr lines, which say why it failed. */
function withServerStderr(cause: unknown, server: CodexAppServer): Error {
  const err = cause instanceof Error ? cause : new Error(String(cause));
  const stderr = server.stderr.trim();
  if (!stderr || err.message.includes(stderr)) return err;
  return new Error(`${err.message}\n${stderr.split('\n').slice(-3).join('\n')}`);
}

/** A tool pair's output: an MCP call's result or error, a status, or the todos. */
function stringifyToolOutput(value: WireValue | undefined): string {
  if (isString(value)) return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function isString<T>(value: T): value is T & string {
  return typeof value === 'string';
}
