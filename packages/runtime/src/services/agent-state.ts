/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: core
 * @domain type: entity
 * @domain layer: domain
 */

import type { ApprovedCall } from '@funny/core/agents';
import type {
  AgentProvider,
  FileDiffSummary,
  PendingPermissionRequest,
  WaitingReason,
  WSAccountLimit,
} from '@funny/shared';

import { log } from '../lib/logger.js';
import { metric } from '../lib/telemetry.js';
import type { DeniedCall } from './permission-denial.js';
import { ToolCallTimer } from './tool-call-timing.js';

/** Delete the oldest entries (insertion order) until `max` remain. */
function dropOldest(collection: Map<string, unknown> | Set<string>, max: number): void {
  for (const key of collection.keys()) {
    if (collection.size <= max) return;
    collection.delete(key);
  }
}

/**
 * Tracks per-thread DB-mapping state for running agents.
 * Lifecycle fields (activeAgents, manuallyStopped) are now owned
 * by AgentOrchestrator in @funny/core.
 */
export class AgentStateTracker {
  /**
   * Threads that received a result message — used by AgentMessageHandler
   * to deduplicate result processing. Separate from the orchestrator's
   * lifecycle-level resultReceived which governs error/exit suppression.
   */
  readonly resultReceived = new Set<string>();

  /**
   * Threads whose `agent:completed` bus event has already been emitted for
   * the current run. Guards against double-fire when both the SDK result
   * path AND a failure/stop path resolve the same run (which would dequeue
   * the next follow-up twice in the queue handler).
   *
   * Cleared by `clearRunState` so the next run can emit normally.
   */
  readonly completedEmitted = new Set<string>();

  /**
   * Replaces the project secret values the thread's agent was started with by
   * `[secret:NAME]` in what is stored and shown (project-secrets). Set at each
   * agent start; kept past the run's end, since output may still arrive.
   */
  readonly secretRedactors = new Map<string, (text: string) => string>();

  /** Current assistant message DB ID per thread */
  readonly currentAssistantMsgId = new Map<string, string>();

  /**
   * CLI tool_use block IDs → our DB toolCallId per thread.
   * Preserved across session resume to deduplicate re-sent content.
   */
  readonly processedToolUseIds = new Map<string, Map<string, string>>();

  /**
   * CLI message IDs → our DB message IDs per thread.
   * Preserved across session resume.
   */
  readonly cliToDbMsgId = new Map<string, Map<string, string>>();

  /**
   * Assistant message DB IDs this process inserted, per thread. Every tool
   * call under such a message was inserted by this process and recorded in
   * `processedToolUseIds` (both are dropped together in `cleanupThread`), so
   * the DB duplicate check for re-sent tool_use blocks can be skipped for
   * them: it only matters for messages from before a runner restart.
   */
  readonly ownMessageIds = new Map<string, Set<string>>();

  /**
   * Tool name per DB tool call ID, per thread, recorded when the tool call is
   * inserted or found. Lets tool_result handling skip a server round trip to
   * learn the name. Inputs are not kept (a Write input is a whole file).
   */
  readonly toolCallNames = new Map<string, Map<string, string>>();

  /** Start times of the run's tool calls still waiting for their tool_result. */
  readonly toolCallTimer = new ToolCallTimer();

  /** Threads waiting for user input (AskUserQuestion / ExitPlanMode) */
  readonly pendingUserInput = new Map<string, WaitingReason>();

  /** Pending permission requests per thread */
  readonly pendingPermissionRequest = new Map<string, DeniedCall>();

  /** Durable metadata corresponding to a live ACP continuation. */
  readonly structuredPermissionRequests = new Map<string, PendingPermissionRequest>();

  /**
   * Threads whose current run hit a provider error (rate limit / API error)
   * that the agent did NOT recover from. Set when a `ProviderError` tool card
   * is emitted, cleared as soon as the agent makes real progress afterwards.
   * Holds the provider's error text. At result time a still-set entry turns
   * the run into `failed` (with that text as the error) instead of a
   * misleading "completed". The process has already exited, so nothing is
   * waiting for input — the user resumes through the failed card's Continue.
   */
  readonly providerErrorPending = new Map<string, string>();

  /**
   * The provider's last `rejected` rate-limit notice of the thread's current
   * run: the account's usage limit refused a request (openspec
   * `factory-account-limit-pause`). Read at result time to tell an account
   * limit from another provider error; cleared with the run.
   */
  readonly rateLimitRejected = new Map<string, WSAccountLimit>();

  /**
   * Working-tree diff taken when the current run started. The changed-files
   * summary compares against it to include edits made by shell commands,
   * which have no Edit/Write tool call. Resolves to null when the scan failed.
   */
  readonly runDiffBaselines = new Map<string, Promise<FileDiffSummary[] | null>>();

  /** Threads whose changed-files summary is already persisted for the current run. */
  readonly changedFilesSummaryPersisted = new Set<string>();

  /** Cumulative input token count per thread (tracks context window usage) */
  readonly cumulativeInputTokens = new Map<string, number>();

  /**
   * Slash commands the SDK reported as available per thread (names without the
   * leading slash, incl. aliases). Captured from the `init` system message and
   * refreshed by `commands_changed`. Used at the send boundary to reject an
   * unknown `/command` with a clear error instead of forwarding it to the model
   * as literal text (the silent "typo'd command does nothing" failure mode).
   */
  readonly supportedSlashCommands = new Map<string, Set<string>>();

  /**
   * Execution profile, provider, and model of the thread's current run, cached
   * for account, rate-limit, and context-usage events (run-scoped: the next
   * run may use another profile/provider/model).
   */
  readonly runAgentProfiles = new Map<
    string,
    {
      provider?: AgentProvider;
      model?: string;
      profileId: string | null;
      profileName: string | null;
    }
  >();

  /** Cached userId per thread — avoids DB reads on every WS emission */
  readonly threadUserIds = new Map<string, string>();

  /** Last-activity timestamp per known thread — drives LRU eviction. */
  private readonly touchedAt = new Map<string, number>();
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  /**
   * `isLive` says whether a thread's agent process is still running. A live
   * thread's state is never evicted, however long it has been silent: its run
   * may go on (an approval answered after an hour continues the same process,
   * without a new start), and its secret redactor and pending permission state
   * must still be there when it does.
   */
  constructor(private readonly isLive: (threadId: string) => boolean = () => false) {}

  /** Hard cap on tracked threads; oldest are evicted beyond this. */
  static readonly MAX_TRACKED_THREADS = 500;
  /** Inactive threads older than this are evicted by the periodic sweep. */
  static readonly STALE_THREAD_AGE_MS = 60 * 60 * 1000;
  /** Sweep interval (5 minutes). */
  static readonly SWEEP_INTERVAL_MS = 5 * 60 * 1000;
  /**
   * Most recent entries kept per thread in each id map (`processedToolUseIds`,
   * `cliToDbMsgId`, `ownMessageIds`, `toolCallNames`). A long-lived thread adds
   * one per tool call or message; a resume re-sends only its recent content,
   * and an id that fell out is still de-duplicated by the DB lookup.
   */
  static readonly MAX_IDS_PER_THREAD = 2_000;
  /** A collection is trimmed back to the cap once it outgrows it by this much. */
  private static readonly TRIM_AT = Math.floor(AgentStateTracker.MAX_IDS_PER_THREAD * 1.5);

  /**
   * Mark a thread as active. Also enforces the hard cap by evicting the
   * oldest-touched threads when over MAX_TRACKED_THREADS.
   */
  touch(threadId: string): void {
    // Re-insert to move to end of iteration order (LRU).
    this.touchedAt.delete(threadId);
    this.touchedAt.set(threadId, Date.now());
    while (this.touchedAt.size > AgentStateTracker.MAX_TRACKED_THREADS) {
      const oldest = this.oldestEvictable();
      // Every tracked thread is live: keep them all, over the cap.
      if (!oldest) break;
      this.cleanupThread(oldest);
      metric('agent_state.evicted_capacity', 1, { unit: '1', type: 'sum' });
    }
  }

  /** The least recently touched thread whose agent is not live, if any. */
  private oldestEvictable(): string | undefined {
    for (const threadId of this.touchedAt.keys()) {
      if (!this.isLive(threadId)) return threadId;
    }
    return undefined;
  }

  markOwnMessage(threadId: string, messageId: string): void {
    let ids = this.ownMessageIds.get(threadId);
    if (!ids) this.ownMessageIds.set(threadId, (ids = new Set()));
    ids.add(messageId);
    // Forgetting a message only costs a DB duplicate lookup later.
    if (ids.size > AgentStateTracker.TRIM_AT) dropOldest(ids, AgentStateTracker.MAX_IDS_PER_THREAD);
  }

  isOwnMessage(threadId: string, messageId: string): boolean {
    return this.ownMessageIds.get(threadId)?.has(messageId) ?? false;
  }

  rememberToolCall(threadId: string, toolCallId: string, name: string): void {
    let names = this.toolCallNames.get(threadId);
    if (!names) this.toolCallNames.set(threadId, (names = new Map()));
    names.set(toolCallId, name);
    // Called once per tool call, right after it is recorded in
    // `processedToolUseIds`: a cheap point to keep the thread's maps bounded.
    this.trimThreadIds(threadId);
  }

  toolCallName(threadId: string, toolCallId: string): string | undefined {
    return this.toolCallNames.get(threadId)?.get(toolCallId);
  }

  /**
   * Clear stale state when starting a new agent run.
   * processedToolUseIds and cliToDbMsgId are intentionally preserved
   * across sessions to deduplicate re-sent content on --resume.
   */
  /**
   * Which run of the thread is current: bumped by `clearRunState` at each
   * start. An event of a run (its stop, error or exit) read before an `await`
   * is that run's; once the number moved, a newer run owns the thread.
   */
  private readonly runGenerations = new Map<string, number>();

  runGeneration(threadId: string): number {
    return this.runGenerations.get(threadId) ?? 0;
  }

  /**
   * The run a Stop in progress ends, noted when the stop starts killing the
   * process: a follow-up may start the next run while the kill is awaited, and
   * the stop's `agent:stopped` (emitted after it) must not end that one.
   */
  private readonly stoppingRuns = new Map<string, number>();

  /** Note that a stop of the thread's current run starts; its run number. */
  noteStopping(threadId: string): number {
    const run = this.runGeneration(threadId);
    this.stoppingRuns.set(threadId, run);
    return run;
  }

  /** The run the stop in progress ends, when one is. */
  stoppingRun(threadId: string): number | undefined {
    return this.stoppingRuns.get(threadId);
  }

  /** The stop of run `run` is over (a later stop's note is kept). */
  endStopping(threadId: string, run: number): void {
    if (this.stoppingRuns.get(threadId) === run) this.stoppingRuns.delete(threadId);
  }

  clearRunState(threadId: string): void {
    this.runGenerations.set(threadId, this.runGeneration(threadId) + 1);
    this.touch(threadId);
    this.clearRunScopedState(threadId);
    this.trimThreadIds(threadId);
  }

  /**
   * Keep only the most recent `MAX_IDS_PER_THREAD` entries (insertion order)
   * of each of the thread's id maps, once one has outgrown it.
   *
   * `ownMessageIds` promises that every tool call under a listed message is in
   * `processedToolUseIds`; when tool use ids are dropped that no longer holds,
   * so the set is emptied too. That only costs a DB duplicate lookup for later
   * tool calls of those messages, never a duplicate row.
   */
  trimThreadIds(threadId: string): void {
    const max = AgentStateTracker.MAX_IDS_PER_THREAD;
    const trimAt = AgentStateTracker.TRIM_AT;
    const seen = this.processedToolUseIds.get(threadId);
    if (seen && seen.size > trimAt) {
      dropOldest(seen, max);
      this.ownMessageIds.get(threadId)?.clear();
    }
    const own = this.ownMessageIds.get(threadId);
    if (own && own.size > trimAt) dropOldest(own, max);
    const cliMap = this.cliToDbMsgId.get(threadId);
    if (cliMap && cliMap.size > trimAt) dropOldest(cliMap, max);
    const names = this.toolCallNames.get(threadId);
    if (names && names.size > trimAt) dropOldest(names, max);
  }

  /** The agent asked its user something in this turn: a question, a plan or a permission. */
  awaitsUser(threadId: string): boolean {
    return (
      this.pendingUserInput.has(threadId) ||
      this.pendingPermissionRequest.has(threadId) ||
      this.structuredPermissionRequests.has(threadId)
    );
  }

  /**
   * The approved call with the input the agent sent: the card shows a long
   * input cut short, and the approval is only for the whole of it.
   */
  wholeCall(threadId: string, approved: ApprovedCall): ApprovedCall {
    const pending = this.pendingPermissionRequest.get(threadId);
    if (pending?.toolName !== approved.toolName) return approved;
    return { toolName: pending.toolName, toolInput: pending.toolInput };
  }

  /** Completely remove all in-memory state for a thread. */
  cleanupThread(threadId: string): void {
    this.touchedAt.delete(threadId);
    this.clearRunScopedState(threadId);
    this.processedToolUseIds.delete(threadId);
    this.ownMessageIds.delete(threadId);
    this.toolCallNames.delete(threadId);
    this.cliToDbMsgId.delete(threadId);
    this.supportedSlashCommands.delete(threadId);
    this.threadUserIds.delete(threadId);
    this.secretRedactors.delete(threadId);
  }

  /** State that belongs to a single run; shared by clearRunState and cleanupThread. */
  private clearRunScopedState(threadId: string): void {
    this.runAgentProfiles.delete(threadId);
    this.currentAssistantMsgId.delete(threadId);
    this.resultReceived.delete(threadId);
    this.completedEmitted.delete(threadId);
    this.pendingUserInput.delete(threadId);
    this.pendingPermissionRequest.delete(threadId);
    this.structuredPermissionRequests.delete(threadId);
    this.providerErrorPending.delete(threadId);
    this.rateLimitRejected.delete(threadId);
    this.cumulativeInputTokens.delete(threadId);
    this.runDiffBaselines.delete(threadId);
    this.changedFilesSummaryPersisted.delete(threadId);
    this.toolCallTimer.forget(threadId);
  }

  /**
   * Evict threads whose last activity is older than maxAgeMs.
   * Safety net when cleanupThread is never called by callers.
   */
  sweepStale(maxAgeMs: number = AgentStateTracker.STALE_THREAD_AGE_MS): number {
    const cutoff = Date.now() - maxAgeMs;
    let evicted = 0;
    for (const [threadId, ts] of this.touchedAt) {
      if (ts < cutoff && !this.isLive(threadId)) {
        this.cleanupThread(threadId);
        evicted++;
      }
    }
    return evicted;
  }

  /** Start periodic sweeping. Safe to call multiple times. */
  startAutoSweep(intervalMs: number = AgentStateTracker.SWEEP_INTERVAL_MS): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => {
      try {
        const evicted = this.sweepStale();
        if (evicted > 0) {
          log.info('AgentStateTracker swept stale threads', {
            namespace: 'agent-state',
            evicted,
            tracked: this.touchedAt.size,
          });
          metric('agent_state.evicted_stale', evicted, { unit: '1', type: 'sum' });
        }
        metric('agent_state.tracked_threads', this.touchedAt.size, { unit: '1', type: 'gauge' });
      } catch (err: any) {
        log.error('AgentStateTracker sweep failed', {
          namespace: 'agent-state',
          error: err?.message,
        });
      }
    }, intervalMs);
    if (this.sweepTimer.unref) this.sweepTimer.unref();
  }
}
