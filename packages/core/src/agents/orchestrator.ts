/**
 * AgentOrchestrator — portable agent lifecycle manager.
 *
 * Owns process creation, start/stop/resume, and lifecycle events.
 * Does NOT touch DB, WebSocket, or any server infrastructure.
 * Consumers subscribe to events for persistence / broadcasting.
 */

import { EventEmitter } from 'events';

import type { AgentProvider, AgentModel, PermissionMode } from '@funny/shared';
import type { ToolPolicyId } from '@funny/shared/tool-policy';
import { err, ok, type Result } from 'neverthrow';

import { createDebugLogger } from '../debug.js';

const dlog = createDebugLogger('orch');
import {
  followUpNeverCutsTurn,
  resolveModelId,
  resolvePermissionMode,
  resolveResumePermissionMode,
  getDefaultAllowedTools,
  getAskModeTools,
  READ_ONLY_AGENT_TOOLS,
  READ_ONLY_SUBAGENT_TOOLS,
  READ_ONLY_PROVIDERS,
} from '@funny/shared/models';

import type { AgentProcessOptions, IAgentProcess, IAgentProcessFactory } from './interfaces.js';
import { canSteer, trySteer, type LiveTurn, type SteerRefusal } from './live-turn.js';
import type { McpServerMap } from './mcp-server-map.js';
import {
  canEnforceNetworkPolicy,
  deniedUnderNetworkPolicy,
  type AgentNetworkPolicy,
} from './network-policy.js';
import {
  isCompatibleSnapshot,
  snapshotProcessOptions,
  type ProcessOptionsSnapshot,
} from './process-snapshot.js';
import { toolsSetToAsk } from './tool-approval.js';
import type { CLIMessage } from './types.js';

/** What `ask` mode removes, on top of the tools the thread denies. */
const ASK_MODE_DISALLOWED_TOOLS = ['Edit', 'Write', 'Bash', 'NotebookEdit', 'TodoWrite'];

// ── Read-only agents ──────────────────────────────────────────────

/** Only these providers have a sandbox that holds a read-only agent to it. */
function assertReadOnlyProvider(provider: AgentProvider, readOnly: boolean | undefined): void {
  if (readOnly !== true || READ_ONLY_PROVIDERS.includes(provider)) return;
  throw new Error(
    `This thread may only read, and ${provider} cannot be held to that: use ${READ_ONLY_PROVIDERS.join(' or ')}.`,
  );
}

/**
 * The network policy the start is held to (a read-only agent has no network
 * anyway). One the provider cannot hold refuses the start: it never runs
 * without it.
 */
function heldNetworkPolicy(
  provider: AgentProvider,
  { readOnly, networkPolicy }: Pick<StartAgentOptions, 'readOnly' | 'networkPolicy'>,
): AgentNetworkPolicy | undefined {
  if (readOnly || !networkPolicy) return undefined;
  const support = canEnforceNetworkPolicy(provider, networkPolicy);
  if (!support.ok) throw new Error(support.reason);
  return networkPolicy;
}

/**
 * The process options of an agent, held to reading when the caller asks
 * (`StartAgentOptions.readOnly`), on a provider that can hold it.
 */
function holdToReadingWhenAsked<O extends { provider: AgentProvider }>(
  opts: O,
  input: Pick<StartAgentOptions, 'readOnly' | 'readOnlyRoots' | 'readOnlyHiddenPaths'>,
): O | ReturnType<typeof holdToReading<O>> {
  return input.readOnly === true ? holdToReading(opts, input) : opts;
}

/**
 * The permission mode a resumed agent runs in: `plan` becomes `acceptEdits`
 * after the user approved the plan, but a read-only agent has no plan to
 * approve and stays as it is.
 */
function resumePermissionOf(
  provider: AgentProvider,
  opts: { permissionMode?: string; readOnly?: boolean },
  keepMode = false,
): string | undefined {
  if (opts.readOnly || keepMode) return opts.permissionMode;
  return resolveResumePermissionMode(provider, opts.permissionMode);
}

/**
 * The process options of a read-only agent (`ClaudeProcessOptions.readOnly`):
 * `plan` is what Codex maps to its read-only sandbox (Claude holds the agent
 * to its own sandbox instead), only the reading tools, and no MCP server,
 * since one could write or start threads (the checks tool is one of them).
 */
function holdToReading<O extends { provider: AgentProvider }>(
  opts: O,
  input: Pick<StartAgentOptions, 'readOnlyRoots' | 'readOnlyHiddenPaths'>,
) {
  const originalPermissionMode: PermissionMode = 'plan';
  return {
    ...opts,
    permissionMode: resolvePermissionMode(opts.provider, 'plan'),
    originalPermissionMode,
    allowedTools: [...READ_ONLY_AGENT_TOOLS, ...READ_ONLY_SUBAGENT_TOOLS],
    mcpServers: undefined,
    redirectChecks: false,
    readOnly: true,
    readOnlyRoots: input.readOnlyRoots,
    readOnlyHiddenPaths: input.readOnlyHiddenPaths,
  };
}

// ── Types ─────────────────────────────────────────────────────────

export interface StartAgentOptions {
  threadId: string;
  prompt: string;
  cwd: string;
  model?: AgentModel;
  permissionMode?: PermissionMode;
  images?: any[];
  disallowedTools?: string[];
  allowedTools?: string[];
  /** The call the user just approved for this start (`ClaudeProcessOptions.approvedCall`). */
  approvedCall?: AgentProcessOptions['approvedCall'];
  /**
   * Cut the live turn: replace the live process even when it could take the
   * prompt, which would then wait for the turn. No plan was approved, so the
   * resumed session keeps its permission mode.
   */
  replaceLive?: boolean;
  /** The thread's tool policy, enforced per call by the provider's pre-tool hook. */
  toolPolicy?: ToolPolicyId;
  provider?: AgentProvider;
  /** Session ID for resume — caller reads this from their storage. */
  sessionId?: string;
  maxTurns?: number;
  /** MCP servers to pass to the agent process (e.g., CDP browser tools) */
  mcpServers?: McpServerMap;
  /** Custom spawn function for sandboxed execution (e.g., Podman container) */
  spawnClaudeCodeProcess?: (options: any) => any;
  /** Custom system prefix for resume — replaces the default "interrupted session" note. */
  systemPrefix?: string;
  /** Additional environment variables to pass to the agent subprocess (e.g., API keys). */
  env?: Record<string, string>;
  /**
   * A digest of the project secrets this start delivers (names, values,
   * descriptions). A live process keeps the environment and system prompt it
   * was spawned with, so a different digest respawns it instead of reusing it.
   */
  secretsKey?: string;
  /** Effort level for Claude SDK — controls thinking depth ('low' | 'medium' | 'high' | 'xhigh' | 'max') */
  effort?: string;
  /** Enable Claude fast mode (higher output speed at premium pricing). Claude SDK only. */
  fastMode?: boolean;
  /** Deny plain check commands in Bash, pointing at `funny_run_checks`. Claude SDK only. */
  redirectChecks?: boolean;
  /** The agent may only read (see `ClaudeProcessOptions.readOnly`). Claude and Codex only. */
  readOnly?: boolean;
  readOnlyRoots?: string[];
  readOnlyHiddenPaths?: string[];
  /** Outbound host allow-list for writable factory steps (openspec factory-definition-and-measurement, D3). */
  networkPolicy?: AgentNetworkPolicy;
  /**
   * Run the Claude process in persistent streaming-input mode so later prompts
   * can steer the live turn instead of respawning. Set when followUpMode ===
   * 'steer'. Claude SDK only.
   */
  steerable?: boolean;
  /**
   * Lookup callback for persisted "always allow / always deny" permission
   * rules. Forwarded to the agent process so the preToolUseHook can
   * short-circuit on a matching rule without prompting the user. See
   * `ClaudeProcessOptions.permissionRuleLookup`.
   */
  permissionRuleLookup?: (query: {
    toolName: string;
    toolInput?: string;
  }) => Promise<{ decision: 'allow' | 'deny' } | null>;
  /**
   * Bypass executor for sensitive-path operations whose rule resolves to
   * "allow". See `ClaudeProcessOptions.bypassExecutor` for the rationale.
   */
  bypassExecutor?: (query: {
    toolName: string;
    toolInput: unknown;
    cwd?: string;
  }) => Promise<{ output: string } | null>;
  /**
   * Steer mode: cancel the in-flight turn before sending the prompt.
   * Requires a live, compatible process that implements `steerPrompt`.
   * Falls back to plain follow-up (sendPrompt) when the live process
   * doesn't support steering or options changed; never falls through
   * to kill+respawn so the cancelled turn's partial output is preserved.
   */
  steer?: boolean;
}

export interface OrchestratorEvents {
  'agent:started': (threadId: string) => void;
  'agent:message': (threadId: string, msg: CLIMessage) => void;
  'agent:error': (threadId: string, error: Error) => void;
  'agent:stopped': (threadId: string) => void;
  'agent:unexpected-exit': (threadId: string, code: number | null) => void;
  /** Emitted when a session resume fails and the session ID is discarded. */
  'agent:session-cleared': (threadId: string) => void;
  /**
   * Emitted instead of `agent:error` when a resumed session fails at once
   * (0 turns: the session belongs to another account, or its transcript is
   * gone). The listener restarts the run with the conversation history in its
   * prompt; without a listener the run fails as before.
   */
  'agent:resume-lost': (threadId: string) => void;
  /**
   * Emitted when an idle agent is reaped (process tree terminated to free
   * memory). NON-destructive: the thread keeps its status and sessionId and
   * resumes on the next message. `idleMs` is how long it had been idle.
   */
  'agent:reaped': (threadId: string, provider: string, idleMs: number) => void;
  /** Emitted when a live process is killed to start another for the same thread. */
  'agent:replaced': (threadId: string) => void;
}

export interface ActiveAgentSnapshot {
  agents: Map<string, IAgentProcess>;
  resultReceived: Set<string>;
  lastActivityAt: Map<string, number>;
  lastOptions: Map<string, ProcessOptionsSnapshot>;
}

export interface AdoptedAgentState {
  resultReceived?: boolean;
  lastActivityAt?: number;
  lastOptions?: ProcessOptionsSnapshot;
}

/** A live process that accepts a follow-up prompt without a respawn. */
function canSendPrompt(
  process: IAgentProcess,
): process is IAgentProcess & Required<Pick<IAgentProcess, 'sendPrompt'>> {
  return typeof process.sendPrompt === 'function';
}

/**
 * Default system-note prepended to a follow-up prompt on session resume so the
 * model continues from where it left off instead of re-planning. Used when the
 * caller doesn't supply its own `systemPrefix`.
 */
export const DEFAULT_RESUME_PREFIX =
  '[SYSTEM NOTE: This is a session resume after an interruption. Your previous session was interrupted mid-execution. Continue from where you left off. Do NOT re-plan or start over — pick up execution from the last completed step.]';

/**
 * The Claude Agent SDK only EXECUTES a slash command (e.g. `/compact`) when the
 * user message STARTS with the command. funny prepends a resume system-note to
 * follow-ups on session resume (see {@link buildEffectivePrompt}); if that note
 * lands in front of `/compact`, the SDK treats the whole message as literal text
 * and hands it to the model. The model then writes a "compacted" summary but the
 * context window is NEVER actually compacted — so no `compact_boundary` fires and
 * the context-usage counter never drops (it keeps climbing). Detect pure
 * slash-command follow-ups so they're sent verbatim.
 *
 * Guards against absolute paths (`/home/user/...`): the first token must be a
 * slash command name (letters, digits, `-`, `_`) with optional Claude namespace
 * segments separated by `:`, and no further slash.
 */
export function isPureSlashCommand(prompt: string): boolean {
  return /^\/[a-zA-Z][\w-]*(?::[a-zA-Z][\w-]*)*(?:\s|$)/.test(prompt.trimStart());
}

/**
 * Extract the command name (without the leading slash) from a pure slash-command
 * prompt — e.g. `"/compact keep notes"` → `"compact"`. Returns `null` when the
 * prompt isn't a pure slash command. Used at the send boundary to validate the
 * command against the SDK-reported list before forwarding.
 */
export function extractSlashCommandName(prompt: string): string | null {
  const m = /^\/([a-zA-Z][\w-]*(?::[a-zA-Z][\w-]*)*)(?:\s|$)/.exec(prompt.trimStart());
  return m ? m[1] : null;
}

/**
 * Build the prompt actually sent to the agent on (re)start. On session resume we
 * prepend a system-note so the model continues instead of re-planning — EXCEPT
 * for slash commands, which must reach the SDK verbatim to be executed (see
 * {@link isPureSlashCommand}).
 */
export function buildEffectivePrompt(
  prompt: string,
  opts: { isResume: boolean; resumePrefix?: string },
): string {
  if (!opts.isResume || isPureSlashCommand(prompt)) return prompt;
  const prefix = opts.resumePrefix ?? DEFAULT_RESUME_PREFIX;
  return `${prefix}\n\n${prompt}`;
}

// ── Orchestrator ──────────────────────────────────────────────────

/**
 * Idle windows (ms) for {@link AgentOrchestrator.getIdleCandidates}. `claude`
 * uses `claudeIdleMs`; every other provider uses `defaultIdleMs`. `0` (or less)
 * disables reaping for that class.
 */
export interface IdleReapPolicy {
  defaultIdleMs: number;
  claudeIdleMs: number;
}

export class AgentOrchestrator extends EventEmitter {
  private activeAgents = new Map<string, IAgentProcess>();
  private resultReceived = new Set<string>();
  private manuallyStopped = new WeakSet<IAgentProcess>();
  /** Processes whose failure was already reported as `agent:error`: their exit is not a second one. */
  private errorReported = new WeakSet<IAgentProcess>();
  /** Processes the idle reaper is ending, until a start or a Stop takes them over. */
  private reaping = new Set<IAgentProcess>();
  /**
   * Last process options applied per thread, used to gate process reuse.
   * Reusing via `sendPrompt()` is only safe when the new request matches
   * the live process on provider, model, cwd, permissionMode, effort, and
   * mcpServers — anything else implies the user changed something that
   * the live agent can't reflect, so we kill + respawn instead.
   */
  private lastOptions = new Map<string, ProcessOptionsSnapshot>();

  /**
   * Wall-clock ms of the most recent agent activity per thread — refreshed on
   * start/adopt, on every emitted message, and on `sendPrompt`/`steerPrompt`
   * reuse. A mid-turn process emits messages continuously, so its timestamp
   * stays fresh and it is structurally ineligible for idle reaping.
   */
  private lastActivityAt = new Map<string, number>();

  constructor(private processFactory: IAgentProcessFactory) {
    super();
  }

  /**
   * Whether the live process would be replaced only because the delivered
   * secrets or the tool lists changed. It then keeps its permission mode on resume: the user
   * approved no plan, so `plan` must not become `acceptEdits`.
   */
  private keepsModeOnReplace(threadId: string, next: ProcessOptionsSnapshot): boolean {
    const prev = this.lastOptions.get(threadId);
    return this.isReusable(threadId, {
      ...next,
      secretsKey: prev?.secretsKey ?? '',
      networkPolicyKey: prev?.networkPolicyKey ?? '',
      toolLimitsKey: prev?.toolLimitsKey ?? '',
    });
  }

  /** Whether the thread has a live process that was started with these options. */
  private isReusable(threadId: string, next: ProcessOptionsSnapshot): boolean {
    const existing = this.activeAgents.get(threadId);
    if (!existing || existing.exited || this.manuallyStopped.has(existing)) return false;
    if (this.reaping.has(existing)) return false;
    return isCompatibleSnapshot(this.lastOptions.get(threadId), next);
  }

  // ── Public API ────────────────────────────────────────────────

  async startAgent(options: StartAgentOptions): Promise<void> {
    const {
      threadId,
      prompt,
      cwd,
      model = 'sonnet',
      permissionMode = 'autoEdit',
      images,
      disallowedTools,
      allowedTools,
      toolPolicy,
      provider = 'claude',
      sessionId,
      maxTurns = 200,
      mcpServers,
      spawnClaudeCodeProcess,
      systemPrefix,
      env,
      effort,
      fastMode,
      redirectChecks,
      steerable,
      permissionRuleLookup,
      bypassExecutor,
      steer,
    } = options;
    // Before anything else: a provider that cannot hold the agent to reading does not start.
    assertReadOnlyProvider(provider, options.readOnly);
    const networkPolicy = heldNetworkPolicy(provider, options);

    dlog.info('startAgent', {
      threadId,
      provider,
      model,
      cwd,
      hasSessionId: !!sessionId,
      permissionMode,
      imageCount: Array.isArray(images) ? images.length : 0,
    });

    const isResume = !!sessionId;
    const nextSnapshot = snapshotProcessOptions({
      provider,
      model,
      cwd,
      permissionMode,
      effort,
      fastMode,
      redirectChecks,
      mcpServers,
      secretsKey: options.secretsKey,
      networkPolicy,
      allowedTools,
      disallowedTools,
      toolPolicy,
    });

    // Reuse gate: if a live process supports sendPrompt and the request is
    // compatible, issue the follow-up on the live process instead of killing
    // + respawning. Keeps the in-memory ACP session warm and avoids
    // loadSession replay (which on gemini-cli re-emits prior assistant
    // messages and tool calls as new updates, duplicating them in the DB).
    // The persisted sessionId in `options.sessionId` is just a reflection
    // of what this same live process emitted via system:init — it does not
    // imply the process is gone. Watcher restarts preserve the compatibility
    // snapshot, so a re-adopted live process can still take the warm path.
    const existing = this.activeAgents.get(threadId);
    // Only a new process takes the approved call.
    const liveAndCompatible =
      !options.approvedCall && !options.replaceLive && this.isReusable(threadId, nextSnapshot);
    const keepsMode = !!options.replaceLive || this.keepsModeOnReplace(threadId, nextSnapshot);

    // Steer path: cancel the in-flight turn, then queue the new prompt on
    // the same session. Requires steerPrompt — if the adapter doesn't
    // implement it (or steerPrompt throws), fall through to the regular
    // sendPrompt reuse path. Never falls through to kill+respawn because
    // that would discard the cancelled turn's partial output.
    if (steer && liveAndCompatible && canSteer(existing!)) {
      dlog.info('Steering live agent process', { threadId, provider });
      // A new turn on the live process: the last turn's result no longer makes
      // it idle (the reaper would kill it mid-turn, and a crash would be silent).
      this.beginReusedTurn(threadId);
      try {
        await existing!.steerPrompt(prompt, images);
        this.lastOptions.set(threadId, nextSnapshot);
        this.lastActivityAt.set(threadId, Date.now());
        this.emit('agent:started', threadId);
        return;
      } catch (e) {
        dlog.warn('steerPrompt failed — falling back to sendPrompt', {
          threadId,
          error: String(e).slice(0, 200),
        });
        // Fall through to sendPrompt reuse below.
      }
    }

    if (liveAndCompatible && canSendPrompt(existing!)) {
      dlog.info('Reusing live agent process via sendPrompt', { threadId, provider });
      this.beginReusedTurn(threadId);
      try {
        await existing!.sendPrompt(prompt, images);
        this.lastOptions.set(threadId, nextSnapshot);
        this.lastActivityAt.set(threadId, Date.now());
        this.emit('agent:started', threadId);
        return;
      } catch (e) {
        dlog.warn('sendPrompt on live process failed — falling back to respawn', {
          threadId,
          error: String(e).slice(0, 200),
        });
        // Fall through to kill + respawn.
      }
    }

    // Kill the thread's process if still running. Asked again after each kill:
    // another start that waited for the same one may have spawned its own
    // meanwhile, and replacing that one alive would leave it out of any Stop's reach.
    for (
      let live = this.activeAgents.get(threadId);
      live && !live.exited;
      live = this.activeAgents.get(threadId)
    ) {
      await this.killForRestart(threadId, live);
    }

    // Clear stale state
    this.resultReceived.delete(threadId);
    this.lastOptions.delete(threadId);

    // Build effective prompt for session resume. buildEffectivePrompt skips the
    // resume system-note for slash commands so e.g. "/compact" reaches the SDK
    // verbatim and actually compacts (see isPureSlashCommand / buildEffectivePrompt).
    if (isResume) {
      dlog.info('Resuming session with sessionId', {
        threadId,
        sessionId,
        slashCommand: isPureSlashCommand(prompt),
      });
    }
    const effectivePrompt = buildEffectivePrompt(prompt, {
      isResume,
      resumePrefix: systemPrefix,
    });

    // Resolve model ID and permission mode via registry
    const resolvedModel = resolveModelId(provider, model);
    const effectivePermissionMode = resolvePermissionMode(provider, permissionMode);

    // Build shared process options
    // In ask mode, restrict to read-only tools regardless of caller-provided lists
    const isAskMode = permissionMode === 'ask';
    const effectiveAllowedTools = isAskMode
      ? getAskModeTools()
      : (allowedTools ?? getDefaultAllowedTools(provider));
    const effectiveDisallowedTools = isAskMode
      ? [...new Set([...ASK_MODE_DISALLOWED_TOOLS, ...(disallowedTools ?? [])])]
      : disallowedTools;
    const fullOpts = {
      threadId,
      prompt: effectivePrompt,
      cwd,
      model: resolvedModel,
      permissionMode: effectivePermissionMode,
      originalPermissionMode: permissionMode,
      allowedTools: effectiveAllowedTools,
      disallowedTools: deniedUnderNetworkPolicy(effectiveDisallowedTools, networkPolicy),
      networkPolicy,
      // From the lists as given: ask mode replaces the allowed one below them.
      askTools: toolsSetToAsk(allowedTools, disallowedTools),
      approvedCall: options.approvedCall,
      toolPolicy,
      maxTurns,
      images,
      provider,
      mcpServers,
      spawnClaudeCodeProcess,
      systemPrefix,
      env,
      effort,
      fastMode,
      redirectChecks,
      steerable,
      permissionRuleLookup,
      bypassExecutor,
    };
    const processOpts = holdToReadingWhenAsked(fullOpts, options);

    dlog.info('processOpts systemPrefix', {
      threadId,
      hasSystemPrefix: !!systemPrefix,
      systemPrefixLength: systemPrefix?.length ?? 0,
      isResume,
    });

    if (isResume) {
      // Downgrade plan → acceptEdits on resume so the agent can actually
      // execute after the user approved the plan.  Without this, the resumed
      // session stays in plan mode and immediately calls ExitPlanMode again.
      // A read-only agent stays read-only on resume: there is no plan to approve.
      const resumePermission = resumePermissionOf(provider, processOpts, keepsMode);
      if (resumePermission !== processOpts.permissionMode) {
        dlog.info('Downgrading permissionMode for resume', {
          threadId,
          from: processOpts.permissionMode,
          to: resumePermission,
        });
        processOpts.permissionMode = resumePermission;
      }
      dlog.info('Starting agent with session resume', { threadId, sessionId });
      this.startWithResume(threadId, processOpts, sessionId!);
    } else {
      dlog.info('Starting agent fresh (no sessionId)', { threadId });
      this.startFresh(threadId, processOpts, sessionId);
    }

    // Record the snapshot so the next follow-up can decide whether to reuse
    // the live process via sendPrompt. Saved after start* returns — startFresh
    // throws on spawn failure, in which case we leave lastOptions cleared.
    this.lastOptions.set(threadId, nextSnapshot);
  }

  /** The thread's live process while its turn is open: no result yet, and nobody is ending it. */
  private liveTurnProcess(threadId: string): IAgentProcess | null {
    const proc = this.activeAgents.get(threadId);
    if (!proc || proc.exited || this.resultReceived.has(threadId)) return null;
    return this.manuallyStopped.has(proc) || this.reaping.has(proc) ? null : proc;
  }

  liveTurn(threadId: string): LiveTurn | null {
    if (!this.liveTurnProcess(threadId)) return null;
    const { provider = '', effort } = this.lastOptions.get(threadId) ?? {};
    return { effort, neverCut: followUpNeverCutsTurn(provider, effort) };
  }

  /**
   * Redirect the open turn with `prompt`, on the process as it was started
   * (openspec thread-message-steer): a message from another thread brings no
   * options of its own. Never replaces the process; when it cannot take the
   * prompt, nothing was sent and the caller delivers it another way.
   */
  async steerLiveTurn(threadId: string, prompt: string): Promise<Result<void, SteerRefusal>> {
    const proc = this.liveTurnProcess(threadId);
    if (!proc) return err('no-live-turn');
    if (this.liveTurn(threadId)?.neverCut) return err('thinking');
    if (!(await trySteer(threadId, proc, prompt))) {
      return err(this.liveTurnProcess(threadId) === proc ? 'unsupported' : 'no-live-turn');
    }
    this.lastActivityAt.set(threadId, Date.now());
    return ok(undefined);
  }

  private async killForRestart(threadId: string, existing: IAgentProcess): Promise<void> {
    dlog.info('Stopping existing agent before restart', { threadId });
    this.manuallyStopped.add(existing);
    this.reaping.delete(existing);
    try {
      await existing.kill();
    } catch {
      /* best-effort */
    }
    // Another start may have replaced it while kill() was awaited.
    if (this.activeAgents.get(threadId) === existing) this.activeAgents.delete(threadId);
    // Its background tasks ended with it; a new process does not know them.
    this.emit('agent:replaced', threadId);
  }

  async stopAgent(threadId: string): Promise<void> {
    const proc = this.activeAgents.get(threadId);
    if (proc) {
      this.manuallyStopped.add(proc);
      this.reaping.delete(proc);
      try {
        await proc.kill();
      } catch (e) {
        dlog.error('Error killing process', { threadId, error: String(e).slice(0, 200) });
      }
      // A start that replaced it during kill() (Pi's abort waits) owns the thread
      // now: no stop is reported. A gone entry (exited during kill) is still ours.
      if ((this.activeAgents.get(threadId) ?? proc) !== proc) return;
      this.activeAgents.delete(threadId);
    }
    this.lastOptions.delete(threadId);
    this.lastActivityAt.delete(threadId);
    this.emit('agent:stopped', threadId);
  }

  isRunning(threadId: string): boolean {
    return this.activeAgents.has(threadId);
  }

  /** The working directories of the live processes, a warm one idling after its result included. */
  activeCwds(): string[] {
    return [...this.activeAgents.keys()].flatMap(
      (threadId) => this.lastOptions.get(threadId)?.cwd ?? [],
    );
  }

  /**
   * Forward a decision to the exact live provider request for this thread.
   * A false result deliberately covers both an absent/replaced process and a
   * stale request id; callers must not restart a turn as a fallback.
   */
  async respondToPermission(
    threadId: string,
    requestId: string,
    decision: import('./types.js').PermissionDecision,
  ): Promise<boolean> {
    const proc = this.activeAgents.get(threadId);
    if (!proc || proc.exited || !proc.respondToPermission) return false;
    return proc.respondToPermission(requestId, decision);
  }

  /** Read the display-safe metadata held by the same live process that owns
   * a pending permission continuation. */
  getPendingPermission(
    threadId: string,
    requestId: string,
  ): { toolName: string; toolInput?: string } | undefined {
    const proc = this.activeAgents.get(threadId);
    if (!proc || proc.exited || !proc.getPendingPermission) return undefined;
    return proc.getPendingPermission(requestId);
  }

  /** Stop a background task of the thread's live process; false when it has none to stop. */
  async stopBackgroundTask(threadId: string, taskId: string): Promise<boolean> {
    const proc = this.activeAgents.get(threadId);
    if (!proc || proc.exited || !proc.stopBackgroundTask) return false;
    return proc.stopBackgroundTask(taskId);
  }

  /**
   * A turn starts on a live process (steer or sendPrompt): it is not idle any
   * more, whatever the last turn's result said, and its quiet time starts now.
   */
  private beginReusedTurn(threadId: string): void {
    this.resultReceived.delete(threadId);
    this.lastActivityAt.set(threadId, Date.now());
  }

  /**
   * Select threads whose live agent process is idle enough to reap.
   *
   * A candidate must be quiescent and turn-terminal: `resultReceived` is the
   * gate — it is set only when the current turn produces a `result` and stays
   * true while the process idles awaiting a follow-up. A mid-turn process (no
   * result yet) and a process paused on a permission prompt (no result yet)
   * are both excluded automatically.
   *
   * Provider policy is binary, mirroring the cold-path resume rule: `claude`
   * uses `claudeIdleMs`, every other provider uses `defaultIdleMs`. A window of
   * `0` (or less) disables reaping for that class. Pure over current state —
   * `nowMs` is injected so callers (and tests) control the clock.
   */
  getIdleCandidates(nowMs: number, policy: IdleReapPolicy): string[] {
    const out: string[] = [];
    for (const [threadId, proc] of this.activeAgents) {
      if (proc.exited) continue;
      if (!this.resultReceived.has(threadId)) continue; // mid-turn or awaiting permission
      const provider = this.lastOptions.get(threadId)?.provider ?? '';
      const idleMs = provider === 'claude' ? policy.claudeIdleMs : policy.defaultIdleMs;
      if (idleMs <= 0) continue; // disabled for this class
      const last = this.lastActivityAt.get(threadId);
      if (last === undefined) continue;
      if (nowMs - last > idleMs) out.push(threadId);
    }
    return out;
  }

  /**
   * Reap an idle agent: terminate its process tree and drop in-memory state.
   *
   * Distinct from {@link stopAgent} — reaping is NON-destructive: it does NOT
   * mark the thread manually stopped, does NOT clear the persisted sessionId,
   * and does NOT change thread status. The next user message resumes the thread
   * through the existing resume / cold-path flow. Emits `agent:reaped` so the
   * runtime can log/meter it without treating it as a stop.
   */
  async reapIdleAgent(threadId: string): Promise<void> {
    const proc = this.activeAgents.get(threadId);
    if (!proc) return;
    const provider = this.lastOptions.get(threadId)?.provider ?? '';
    const last = this.lastActivityAt.get(threadId);
    const idleMs = last !== undefined ? Date.now() - last : 0;

    this.reaping.add(proc);
    try {
      await proc.kill();
    } catch (e) {
      dlog.error('Error reaping idle agent', { threadId, error: String(e).slice(0, 200) });
    }

    // A message or a Stop took the process over during kill(): the thread's state is
    // theirs, or already the new process's, and nothing was reaped. A gone entry (it
    // exited during kill) is still ours. resultReceived is true here, so the exit
    // handler does not emit agent:unexpected-exit.
    const takenOver = !this.reaping.delete(proc);
    if (takenOver || (this.activeAgents.get(threadId) ?? proc) !== proc) return;
    this.activeAgents.delete(threadId);
    this.lastOptions.delete(threadId);
    this.lastActivityAt.delete(threadId);
    this.resultReceived.delete(threadId);

    this.emit('agent:reaped', threadId, provider, idleMs);
  }

  /**
   * Clean up all in-memory state for a thread.
   * Call when deleting/archiving a thread.
   */
  cleanupThread(threadId: string): void {
    const proc = this.activeAgents.get(threadId);
    if (proc) this.manuallyStopped.delete(proc);
    this.activeAgents.delete(threadId);
    this.resultReceived.delete(threadId);
    this.lastOptions.delete(threadId);
    this.lastActivityAt.delete(threadId);
  }

  /**
   * Extract active agent processes WITHOUT killing them.
   * Used to preserve agents across bun --watch restarts.
   * Returns the current active agents plus the state needed to keep reaping
   * and process reuse correct after re-adoption, then clears internal state.
   */
  extractActiveAgentSnapshot(): ActiveAgentSnapshot {
    const agents = new Map(this.activeAgents);
    const resultReceived = new Set(this.resultReceived);
    const lastActivityAt = new Map(this.lastActivityAt);
    const lastOptions = new Map(this.lastOptions);
    // Detach: remove all our listeners so the old orchestrator
    // doesn't interfere when these processes emit events.
    for (const [, proc] of agents) {
      proc.removeAllListeners();
    }
    this.activeAgents.clear();
    this.resultReceived.clear();
    this.lastOptions.clear();
    this.lastActivityAt.clear();
    return { agents, resultReceived, lastActivityAt, lastOptions };
  }

  /**
   * Adopt a surviving agent process (from a previous module evaluation).
   * Wires fresh event handlers so messages flow to the new DB + WebSocket.
   */
  adoptProcess(threadId: string, proc: IAgentProcess, state: AdoptedAgentState = {}): void {
    this.wireProcessHandlers(proc, threadId);
    if (state.resultReceived) {
      this.resultReceived.add(threadId);
    }
    if (state.lastActivityAt !== undefined) {
      this.lastActivityAt.set(threadId, state.lastActivityAt);
    }
    if (state.lastOptions) {
      this.lastOptions.set(threadId, state.lastOptions);
    }
    dlog.info('Adopted surviving agent', { threadId });
  }

  /**
   * Kill all active agent processes (runner shutdown). Each one is marked as
   * stopped first, so its exit is not reported as an unexpected exit: the
   * caller decides what the interrupted threads become. Returns their ids.
   */
  async stopAll(): Promise<string[]> {
    const entries = [...this.activeAgents.entries()];
    if (entries.length === 0) return [];
    dlog.info('Stopping all agents', { count: entries.length });
    await Promise.allSettled(
      entries.map(async ([threadId, proc]) => {
        this.manuallyStopped.add(proc);
        try {
          await proc.kill();
        } catch (e) {
          dlog.error('Error killing agent', { threadId, error: String(e).slice(0, 200) });
        }
        if ((this.activeAgents.get(threadId) ?? proc) !== proc) return;
        this.activeAgents.delete(threadId);
        this.lastOptions.delete(threadId);
      }),
    );
    dlog.info('All agents stopped');
    return entries.map(([threadId]) => threadId);
  }

  // ── Process wiring ─────────────────────────────────────────────

  /**
   * Wire the standard message/error/exit handlers to a process.
   * Used for both fresh starts and as a fallback after failed resume.
   */
  private wireProcessHandlers(proc: IAgentProcess, threadId: string): void {
    this.activeAgents.set(threadId, proc);
    this.resultReceived.delete(threadId);
    // Seed activity on start/adopt so a freshly wired (or adopted-after-restart)
    // process is never reaped on the next sweep.
    this.lastActivityAt.set(threadId, Date.now());

    proc.on('message', (msg: CLIMessage) => {
      if (this.activeAgents.get(threadId) !== proc) {
        dlog.debug('Ignoring message from stale process', { threadId, type: msg.type });
        return;
      }
      if (this.manuallyStopped.has(proc)) {
        dlog.debug('Suppressing message for manually stopped agent', { threadId, type: msg.type });
        return;
      }
      this.lastActivityAt.set(threadId, Date.now());
      dlog.debug('wireProcessHandlers message', {
        threadId,
        type: msg.type,
        subtype: 'subtype' in msg ? msg.subtype : undefined,
      });
      if (msg.type === 'result') {
        this.resultReceived.add(threadId);
      }
      this.emit('agent:message', threadId, msg);
    });

    proc.on('error', (err: Error) => {
      if (this.activeAgents.get(threadId) !== proc) {
        dlog.debug('Ignoring error from stale process', { threadId });
        return;
      }
      if (this.manuallyStopped.has(proc)) {
        dlog.debug('Suppressing error for manually stopped agent', { threadId });
        return;
      }
      dlog.error('Process error', { threadId, error: String(err).slice(0, 200) });
      if (!this.resultReceived.has(threadId)) {
        this.errorReported.add(proc);
        this.emit('agent:error', threadId, err);
      }
    });

    proc.on('session-invalidated', () => {
      dlog.warn('Process reported invalidated session — clearing sessionId', { threadId });
      this.emit('agent:session-cleared', threadId);
    });

    proc.on('exit', (code: number | null) => {
      const isActiveProcess = this.activeAgents.get(threadId) === proc;
      const wasManuallyStopped = this.manuallyStopped.has(proc);
      dlog.info('Process exit', {
        threadId,
        code,
        hadResult: this.resultReceived.has(threadId),
        manuallyStopped: wasManuallyStopped,
        staleProcess: !isActiveProcess,
      });
      // Only remove if THIS proc is still the active one — a newer process
      // may already have replaced it in the map (race during kill + restart).
      if (isActiveProcess) {
        this.activeAgents.delete(threadId);
        this.lastOptions.delete(threadId);
        this.lastActivityAt.delete(threadId);
      }

      if (!isActiveProcess) {
        this.manuallyStopped.delete(proc);
        dlog.debug('Ignoring exit from stale process', { threadId, code });
        return;
      }

      if (wasManuallyStopped) {
        this.manuallyStopped.delete(proc);
        this.resultReceived.delete(threadId);
        return;
      }

      if (!this.resultReceived.has(threadId) && !this.errorReported.has(proc)) {
        dlog.warn('Unexpected exit (no result received)', { threadId, code });
        this.emit('agent:unexpected-exit', threadId, code);
      }

      // Defer cleanup so the error handler can still check resultReceived
      // if an error event fires shortly after exit (e.g., container teardown).
      this.clearResultFlagLater(threadId);
    });
  }

  /**
   * Forget that the exited process delivered its result, after a grace period
   * in which an error handler may still ask. The flag is keyed by thread, so a
   * process started for the same thread in the meantime now owns it: clearing
   * it then would make that run's own exit look like one without a result.
   */
  private clearResultFlagLater(threadId: string): void {
    setTimeout(() => {
      if (!this.activeAgents.has(threadId)) this.resultReceived.delete(threadId);
    }, 1000);
  }

  /**
   * Wire resume-aware handlers that detect stale sessions and auto-retry.
   * If the process exits without ever producing a message, falls back
   * to a fresh session via `onStaleSession`.
   */
  private wireResumeHandlers(
    proc: IAgentProcess,
    threadId: string,
    onStaleSession: () => void,
    onImmediateError?: () => void,
  ): void {
    this.activeAgents.set(threadId, proc);
    this.resultReceived.delete(threadId);
    this.lastActivityAt.set(threadId, Date.now());

    let gotMessage = false;
    let immediateError = false;

    proc.on('message', (msg: CLIMessage) => {
      if (this.activeAgents.get(threadId) !== proc) {
        dlog.debug('Ignoring resume message from stale process', { threadId, type: msg.type });
        return;
      }
      if (this.manuallyStopped.has(proc)) {
        dlog.debug('Suppressing resume message for manually stopped agent', {
          threadId,
          type: msg.type,
        });
        return;
      }
      // A start-progress message is not an answer from the resumed session:
      // the stale-session detection below must still see "no message".
      if (msg.type !== 'startup') gotMessage = true;
      this.lastActivityAt.set(threadId, Date.now());
      dlog.debug('wireResumeHandlers message', {
        threadId,
        type: msg.type,
        subtype: 'subtype' in msg ? msg.subtype : undefined,
        firstMessage: !gotMessage,
      });
      if (msg.type === 'result') {
        // Detect immediate session failure: the CLI started, but produced an
        // error result with 0 turns — the session was recognised but the
        // working directory (or some other env) changed so it crashed right
        // away. Treat this the same as a stale session so we can retry fresh.
        const r = msg;
        if (
          r.subtype === 'error_during_execution' &&
          (r.num_turns === 0 || r.num_turns === undefined)
        ) {
          dlog.warn(
            'Resume produced immediate error result (0 turns) — treating as stale session',
            {
              threadId,
              subtype: r.subtype,
              numTurns: r.num_turns,
            },
          );
          immediateError = true;
          // Do NOT mark resultReceived — let exit handler trigger recovery
          return;
        }

        this.resultReceived.add(threadId);
      }
      this.emit('agent:message', threadId, msg);
    });

    proc.on('session-invalidated', () => {
      dlog.warn('Resume process reported invalidated session — clearing sessionId', { threadId });
      this.emit('agent:session-cleared', threadId);
    });

    proc.on('error', (err: Error) => {
      if (this.activeAgents.get(threadId) !== proc) {
        dlog.debug('Ignoring resume error from stale process', { threadId });
        return;
      }
      if (this.manuallyStopped.has(proc)) {
        dlog.debug('Suppressing resume error for manually stopped agent', { threadId });
        return;
      }
      if (!gotMessage || immediateError) {
        dlog.warn('Resume error before any message (stale session?)', {
          threadId,
          error: String(err).slice(0, 200),
        });
        return;
      }
      dlog.error('Resume process error (after messages)', {
        threadId,
        error: String(err).slice(0, 200),
      });
      if (!this.resultReceived.has(threadId)) {
        this.errorReported.add(proc);
        this.emit('agent:error', threadId, err);
      }
    });

    proc.on('exit', (code: number | null) => {
      const isActiveProcess = this.activeAgents.get(threadId) === proc;
      const wasManuallyStopped = this.manuallyStopped.has(proc);
      dlog.info('Resume process exit', {
        threadId,
        code,
        gotMessage,
        immediateError,
        hadResult: this.resultReceived.has(threadId),
        manuallyStopped: wasManuallyStopped,
        staleProcess: !isActiveProcess,
      });
      // Only remove if THIS proc is still the active one — a newer process
      // may already have replaced it in the map (race during kill + restart).
      if (isActiveProcess) {
        this.activeAgents.delete(threadId);
        this.lastOptions.delete(threadId);
        this.lastActivityAt.delete(threadId);
      }

      if (!isActiveProcess) {
        this.manuallyStopped.delete(proc);
        dlog.debug('Ignoring resume exit from stale process', { threadId, code });
        return;
      }

      if (wasManuallyStopped) {
        this.manuallyStopped.delete(proc);
        this.resultReceived.delete(threadId);
        return;
      }

      if (!gotMessage) {
        dlog.warn('Stale session detected — retrying fresh', { threadId, code });
        onStaleSession();
        return;
      }

      if (immediateError) {
        dlog.warn('Immediate error during resume — failing with recovery flag', {
          threadId,
          code,
        });
        (onImmediateError ?? onStaleSession)();
        return;
      }

      if (!this.resultReceived.has(threadId) && !this.errorReported.has(proc)) {
        dlog.warn('Resume unexpected exit (no result)', { threadId, code });
        this.emit('agent:unexpected-exit', threadId, code);
      }
      this.clearResultFlagLater(threadId);
    });
  }

  // ── Start strategies ───────────────────────────────────────────

  /** Start a fresh (non-resume) agent process. */
  private startFresh(threadId: string, processOpts: AgentProcessOptions, sessionId?: string): void {
    dlog.info('startFresh', { threadId, hasSessionId: !!sessionId });
    const proc = this.processFactory.create({ ...processOpts, sessionId });
    this.wireProcessHandlers(proc, threadId);

    try {
      proc.start();
      this.emit('agent:started', threadId);
    } catch (err) {
      dlog.error('startFresh failed', { threadId, error: String(err).slice(0, 200) });
      this.activeAgents.delete(threadId);
      throw err;
    }
  }

  /**
   * Start a resume agent process with auto-retry on stale session.
   * If the session is stale (crashes before producing any output),
   * transparently falls back to a fresh session.
   */
  private startWithResume(
    threadId: string,
    processOpts: AgentProcessOptions,
    sessionId: string,
  ): void {
    const resumeProc = this.processFactory.create({ ...processOpts, sessionId });

    const retryFresh = () => {
      dlog.warn('Resume failed, retrying without session', { threadId, sessionId });
      this.emit('agent:session-cleared', threadId);

      const freshProc = this.processFactory.create({ ...processOpts, sessionId: undefined });
      this.wireProcessHandlers(freshProc, threadId);

      try {
        freshProc.start();
      } catch (freshErr) {
        this.activeAgents.delete(threadId);
        this.emit(
          'agent:error',
          threadId,
          freshErr instanceof Error ? freshErr : new Error(String(freshErr)),
        );
      }
    };

    // When the session produces an immediate error result (0 turns), the
    // prompt doesn't contain the conversation history — retrying fresh here
    // would lose context. The session is cleared and the runtime restarts the
    // run with the conversation rebuilt into the prompt (`agent:resume-lost`).
    // Without a listener the thread fails, and the next user message recovers
    // the context instead.
    const failWithRecovery = () => {
      this.emit('agent:session-cleared', threadId);
      if (this.listenerCount('agent:resume-lost') > 0) {
        dlog.warn('Resume failed — restarting with recovered context', { threadId, sessionId });
        this.emit('agent:resume-lost', threadId);
        return;
      }
      dlog.warn('Resume failed — failing with context recovery flag', { threadId, sessionId });
      const msg =
        'Session resume failed (0 turns). Re-send your message to continue with full conversation context.';
      this.emit('agent:error', threadId, new Error(msg));
    };

    // A resume that ends before any message (a stale session, or a process that
    // could not launch) is restarted with the conversation rebuilt into the
    // prompt when the runtime listens: retrying fresh sends the latest message
    // alone, and the new agent loses the whole conversation.
    const onNoMessage = () =>
      this.listenerCount('agent:resume-lost') > 0 ? failWithRecovery() : retryFresh();

    this.wireResumeHandlers(resumeProc, threadId, onNoMessage, failWithRecovery);

    try {
      resumeProc.start();
      this.emit('agent:started', threadId);
    } catch {
      onNoMessage();
    }
  }
}
