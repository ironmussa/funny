/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: core
 * @domain type: event-handler
 * @domain layer: application
 * @domain emits: agent:completed
 * @domain depends: AgentOrchestrator, AgentStateTracker, AgentMessageHandler, ThreadManager, WSBroker, ThreadEventBus
 *
 * Handles all event subscriptions from the AgentOrchestrator, serializes
 * per-thread message queues, and routes events to DB + WebSocket + event bus.
 */

import type { AgentOrchestrator } from '@funny/core/agents';
import type { WSEvent, ThreadStatus, TurnOutcomeEventData } from '@funny/shared';
import { errorMessage } from '@funny/shared/errors';

import { log } from '../lib/logger.js';
import { metric, type startSpan } from '../lib/telemetry.js';
import { countRefusedClaudeStart } from '../utils/claude-executable.js';
import type { AgentMessageHandler } from './agent-message-handler.js';
import { redactDeep } from './agent-startup/project-secrets.js';
import type { AgentStateTracker } from './agent-state.js';
import { endAgentTaskJobs } from './agent-task-jobs.js';
import { flushPendingMessageUpdates } from './remote-thread-data-client.js';
import type { IThreadManager, IWSBroker } from './server-interfaces.js';
import { getServices } from './service-registry.js';
import {
  threadEventBus,
  type AgentCompletedEvent,
  type AgentTurnEndedEvent,
} from './thread-event-bus.js';
import { transitionStatus } from './thread-status-machine.js';

/** The `data` of the realtime event of type `T`. */
export type WSEventData<T extends WSEvent['type']> = Extract<WSEvent, { type: T }>['data'];

/**
 * The context recovery a failed run leaves on its thread.
 *
 * - A lost permission continuation is durable, so a reload tells the user why
 *   the former approval card disappeared rather than reconstructing it from
 *   historic tools.
 * - Any other pending recovery (the thread moved to a worktree, a stale
 *   session, a model change) is kept: its session is already cleared, so
 *   dropping the reason would start the next run without the conversation.
 * - The expired-permission marker of an earlier failure is cleared.
 */
/**
 * The `contextRecoveryReason` field of a failure's update, or nothing when the
 * reason does not change. `current` was read before the failure's write, so
 * writing it back would undo a reason set meanwhile (the session cleared by a
 * failed resume), and the next start would begin a fresh agent with no history.
 */
export function recoveryReasonUpdate(
  current: string | null | undefined,
  lostPermissionContinuation: boolean,
): { contextRecoveryReason?: string | null } {
  const next = recoveryReasonAfterFailure(current, lostPermissionContinuation);
  return next === (current ?? null) ? {} : { contextRecoveryReason: next };
}

export function recoveryReasonAfterFailure(
  current: string | null | undefined,
  lostPermissionContinuation: boolean,
): string | null {
  if (lostPermissionContinuation) return 'permission-request-expired';
  if (!current || current === 'permission-request-expired') return null;
  return current;
}

/** How the run of a thread's latest user message ended. */
type TurnEnd = Pick<AgentCompletedEvent, 'threadId' | 'status' | 'error'> & {
  userId: string | undefined;
};

export class AgentEventRouter {
  /** Per-thread message queue to serialize async message handling. */
  private messageQueues = new Map<string, Promise<void>>();

  private runSpans = new Map<string, ReturnType<typeof startSpan>>();
  private endRunSpanFn:
    | ((threadId: string, status: 'ok' | 'error', errorMsg?: string) => void)
    | null = null;
  private readonly agentCompletedListener = (event: AgentCompletedEvent): void => {
    if (this.runSpans.has(event.threadId)) {
      const status = event.status === 'completed' ? 'ok' : 'error';
      this.endRunSpanFn?.(
        event.threadId,
        status,
        event.status !== 'completed' ? event.status : undefined,
      );
    }
    void this.recordTurnOutcome(event);
  };

  /** A held turn ended: its process's span ends, the run's outcome waits for the real end. */
  private readonly agentTurnEndedListener = (event: AgentTurnEndedEvent): void => {
    if (this.runSpans.has(event.threadId)) this.endRunSpanFn?.(event.threadId, 'ok');
  };

  /**
   * Record how the run for the latest user message ended (completed / failed /
   * stopped) as a `turn_outcome` thread event, so every past turn — not just
   * the thread's current status — can show its outcome after a reload.
   * `agent:completed` fires once per run for every terminal path; a start that
   * failed has no run to complete, so the lifecycle records its own. Best effort:
   * never rejects.
   */
  async recordTurnOutcome(event: TurnEnd): Promise<void> {
    try {
      await this.persistTurnOutcome(event);
    } catch (err) {
      log.warn('Failed to persist turn outcome', {
        namespace: 'agent',
        threadId: event.threadId,
        error: String(err),
      });
    }
  }

  private async persistTurnOutcome(event: TurnEnd): Promise<void> {
    const detail = await this.threadManager.getThreadWithMessages(event.threadId, 1);
    // SAFETY: the server answers data:get_thread_with_messages with a ThreadWithMessages,
    // which carries `lastUserMessage` that RuntimeThreadWithMessages does not declare;
    // every level is optional-chained, so a response without it yields undefined.
    const userMessageId = (detail as { lastUserMessage?: { id?: string } } | null)?.lastUserMessage
      ?.id;
    if (!userMessageId) return;

    const createdAt = new Date().toISOString();
    // An inferred object type (unlike the interface) is assignable to the event's record.
    const data = {
      userMessageId,
      status: event.status,
      completedAt: createdAt,
      // The reason can quote a secret the agent was given: this copy is stored.
      ...(event.error
        ? { error: redactDeep(event.error, this.state.secretRedactors.get(event.threadId)) }
        : null),
    } satisfies TurnOutcomeEventData;
    await getServices().threadEvents.saveThreadEvent(event.threadId, 'turn_outcome', data);
    this.emitWSToUser(event.threadId, event.userId, 'thread:event', {
      event: {
        id: crypto.randomUUID(),
        threadId: event.threadId,
        type: 'turn_outcome',
        data: JSON.stringify(data),
        createdAt,
      },
    });
  }

  constructor(
    private orchestrator: AgentOrchestrator,
    private state: AgentStateTracker,
    private messageHandler: AgentMessageHandler,
    private threadManager: IThreadManager,
    private wsBroker: IWSBroker,
  ) {
    this.subscribeOrchestrator();
    this.subscribeEventBus();
  }

  /** Wire up the shared run spans and endRunSpan callback from the lifecycle manager */
  setSpanContext(
    runSpans: Map<string, ReturnType<typeof startSpan>>,
    endRunSpan: (threadId: string, status: 'ok' | 'error', errorMsg?: string) => void,
  ): void {
    this.runSpans = runSpans;
    this.endRunSpanFn = endRunSpan;
  }

  // ── Orchestrator event subscriptions ───────────────────────────

  /** Runs `work` after the thread's messages already received, in order. */
  private afterThreadMessages(threadId: string, what: string, work: () => Promise<void>): void {
    const prev = this.messageQueues.get(threadId) ?? Promise.resolve();
    const next = prev.then(work).catch((err) => {
      log.error(`Unhandled error in ${what} handler`, {
        namespace: 'agent',
        threadId,
        error: errorMessage(err),
      });
    });
    this.messageQueues.set(threadId, next);
    // Drop the entry once the tail settles — but only if nothing was chained
    // after it, otherwise the next message would skip the one still running.
    void next.then(() => {
      if (this.messageQueues.get(threadId) === next) this.messageQueues.delete(threadId);
    });
  }

  private subscribeOrchestrator(): void {
    this.orchestrator.on('agent:message', (threadId: string, msg: any) => {
      this.afterThreadMessages(threadId, 'agent:message', async () => {
        await this.messageHandler.handle(threadId, msg);
        metric('agent.messages', 1, { unit: '1', type: 'sum' });
      });
    });

    // The agent's process ended or was replaced: the background tasks its CLI
    // ran ended with it (agent-task-jobs.ts). After its last messages, so a
    // task announced just before is ended too.
    const endTasks = (threadId: string) =>
      this.afterThreadMessages(threadId, 'agent task end', () => endAgentTaskJobs(threadId));
    for (const event of [
      'agent:stopped',
      'agent:error',
      'agent:unexpected-exit',
      'agent:reaped',
      'agent:replaced',
    ] as const) {
      this.orchestrator.on(event, endTasks);
    }

    this.orchestrator.on('agent:error', (threadId: string, err: Error) => {
      countRefusedClaudeStart(err);
      // The error can quote what the agent's process printed (its stderr).
      const message = redactDeep(err.message, this.state.secretRedactors.get(threadId));
      void this.handleAgentFailure(threadId, message).catch((innerErr) => {
        log.error('Unhandled error in agent:error handler', {
          namespace: 'agent',
          threadId,
          error: errorMessage(innerErr),
        });
      });
    });

    this.orchestrator.on('agent:unexpected-exit', (threadId: string) => {
      void this.handleAgentFailure(
        threadId,
        'Agent process exited unexpectedly without a result',
      ).catch((err) => {
        log.error('Unhandled error in agent:unexpected-exit handler', {
          namespace: 'agent',
          threadId,
          error: errorMessage(err),
        });
      });
    });

    this.orchestrator.on('agent:stopped', (threadId: string) => {
      // The run this stop ends: the one current when the stop began killing
      // it (a follow-up may have started the next one during the kill), else
      // the current one. A follow-up may also start the next one meanwhile.
      const run = this.state.stoppingRun(threadId) ?? this.state.runGeneration(threadId);
      void (async () => {
        log.info('Agent stopped', { namespace: 'agent', threadId });
        await this.expireStructuredPermission(threadId);
        // Drain debounced update_message buffers so a user-initiated stop
        // doesn't drop the last 100ms of streamed text from the DB.
        flushPendingMessageUpdates();
        this.endRunSpanFn?.(threadId, 'ok');
        const thread = await this.threadManager.getThread(threadId);
        if (this.supersededRun(threadId, run, 'stopped')) return;
        const userId = thread?.userId;
        const currentStatus = thread?.status ?? 'running';
        const { status } = transitionStatus(
          threadId,
          { type: 'STOP' },
          // SAFETY: threads.status is only written from thread state machine results
          // (or the 'running' default above), so the stored string is a ThreadStatus.
          currentStatus as ThreadStatus,
        );
        await this.threadManager.updateThread(threadId, {
          status,
          completedAt: new Date().toISOString(),
        });
        if (this.supersededRun(threadId, run, 'stopped')) return;
        this.emitWSToUser(threadId, userId, 'agent:status', { status });
        await this.persistChangedFilesSummary(threadId);
        if (thread) await this.emitAgentCompleted(threadId, thread, 'stopped', run);
      })().catch((err) => {
        log.error('Unhandled error in agent:stopped handler', {
          namespace: 'agent',
          threadId,
          error: errorMessage(err),
        });
      });
    });

    this.orchestrator.on('agent:session-cleared', (threadId: string) => {
      void (async () => {
        log.warn('Clearing stale sessionId after resume failure', { namespace: 'agent', threadId });
        await this.threadManager.updateThread(threadId, {
          sessionId: null,
          contextRecoveryReason: 'stale-session',
        });
      })().catch((err) => {
        log.error('Unhandled error in agent:session-cleared handler', {
          namespace: 'agent',
          threadId,
          error: errorMessage(err),
        });
      });
    });

    this.orchestrator.on('agent:reaped', (threadId: string, provider: string, idleMs: number) => {
      // Non-destructive: an idle agent's process tree was freed. Log + meter
      // only — do NOT transition thread status (contrast with agent:stopped).
      // The thread stays completed/waiting and resumes on the next message.
      log.info('Agent reaped (idle)', { namespace: 'agent', threadId, provider, idleMs });
      metric('agent.idle_reaped', 1, { unit: '1', type: 'sum', attributes: { provider } });
    });
  }

  // ── Event bus subscription ─────────────────────────────────────

  private subscribeEventBus(): void {
    threadEventBus.on('agent:completed', this.agentCompletedListener);
    threadEventBus.on('agent:turn-ended', this.agentTurnEndedListener);
  }

  // ── Helpers ────────────────────────────────────────────────────

  emitWSToUser<T extends WSEvent['type']>(
    threadId: string,
    userId: string | undefined,
    type: T,
    data: WSEventData<T>,
  ): void {
    // SAFETY: `data` is WSEventData<T>, the data of the WSEvent member whose `type` is T,
    // so the object is that member; TypeScript cannot correlate the generic pair itself.
    const event = { type, threadId, data } as WSEvent;
    if (userId) {
      this.wsBroker.emitToUser(userId, event);
    } else {
      this.wsBroker.emit(event);
    }
  }

  async emitAgentCompleted(
    threadId: string,
    thread: {
      projectId: string;
      userId: string;
      worktreePath?: string | null;
      cost?: number | null;
    },
    status: 'completed' | 'failed' | 'stopped',
    /**
     * The run this completion ends, when the caller read it before awaiting
     * (a stop or failure): nothing is emitted once a newer run owns the thread.
     */
    run?: number,
    /** Why the agent ended without a result. */
    error?: string,
  ): Promise<void> {
    if (run !== undefined && this.supersededRun(threadId, run, status)) return;
    // Idempotency: skip if the bus event was already emitted for this run.
    // Both the SDK result path (agent-message-handler) and the failure/stop
    // paths can resolve the same run if the process exits or is stopped
    // shortly after a normal completion — emitting twice would cause the
    // queue handler to dequeue the next follow-up message twice.
    if (this.state.completedEmitted.has(threadId)) {
      log.warn('Suppressing duplicate agent:completed emission', {
        namespace: 'agent',
        threadId,
        status,
      });
      metric('agent.completed_emit_suppressed', 1, {
        unit: '1',
        type: 'sum',
        attributes: { status },
      });
      return;
    }
    this.state.completedEmitted.add(threadId);

    const project = thread.projectId
      ? await getServices().projects.getProject(thread.projectId)
      : undefined;
    // The newer run's start cleared the marker above: its own completion emits.
    if (run !== undefined && this.supersededRun(threadId, run, status)) return;
    threadEventBus.emit('agent:completed', {
      threadId,
      projectId: thread.projectId,
      userId: thread.userId,
      cwd: thread.worktreePath ?? project?.path ?? '',
      worktreePath: thread.worktreePath ?? null,
      status,
      cost: thread.cost ?? 0,
      error,
    });
  }

  /**
   * End a run whose last turn ended while a command held the thread, now that
   * nothing holds it and no turn follows (`settleHeldThread`,
   * `agent-job-manager.ts`): the stored `running` becomes `completed`, with
   * what `handleResult` does at a run's end. The browser gets `agent:status`,
   * not `agent:result`: a thread that ended because its command was cancelled
   * is not announced as finished. False when the thread was not `running`.
   */
  async completeHeldRun(threadId: string): Promise<boolean> {
    const thread = await this.threadManager.getThread(threadId);
    if (!thread || thread.status !== 'running') return false;
    const { status } = transitionStatus(threadId, { type: 'COMPLETE' }, 'running');
    await this.threadManager.updateThread(threadId, {
      status,
      completedAt: new Date().toISOString(),
    });
    if (thread.stage === 'in_progress') {
      await this.threadManager.updateThread(threadId, { stage: 'review' });
      const project = thread.projectId
        ? await getServices().projects.getProject(thread.projectId)
        : undefined;
      threadEventBus.emit('thread:stage-changed', {
        threadId,
        projectId: thread.projectId,
        userId: thread.userId,
        worktreePath: thread.worktreePath ?? null,
        cwd: thread.worktreePath ?? project?.path ?? '',
        fromStage: 'in_progress',
        toStage: 'review',
      });
    }
    this.emitWSToUser(threadId, thread.userId, 'agent:status', { status });
    await this.persistChangedFilesSummary(threadId);
    await this.emitAgentCompleted(threadId, thread, 'completed');
    return true;
  }

  /** Stopped or failed runs still get their "files changed" card. Best-effort. */
  private async persistChangedFilesSummary(threadId: string): Promise<void> {
    await this.messageHandler.persistChangedFilesSummary(threadId).catch((err) => {
      log.warn('Failed to persist changed-files summary', {
        namespace: 'agent',
        threadId,
        // SAFETY: only `.message` is read, optional-chained; for a rejection that is not
        // Error-like it is undefined and `String(err)` is logged instead.
        error: (err as Error)?.message ?? String(err),
      });
    });
  }

  /**
   * The runner is shutting down and stopped this thread's agent: the run did not
   * fail, it was cut short. The thread becomes `interrupted` (or a recoverable
   * `waiting` when a permission continuation was lost, as for a failure), with
   * no error card and no `agent:completed`.
   */
  async interruptForShutdown(threadId: string): Promise<void> {
    const lostPermissionContinuation = await this.expireStructuredPermission(threadId);
    flushPendingMessageUpdates();
    const thread = await this.threadManager.getThread(threadId);
    if (!thread) return;
    // SAFETY: threads.status is only written from thread state machine results.
    const currentStatus = thread.status as ThreadStatus;
    const { status: interrupted } = transitionStatus(
      threadId,
      { type: 'INTERRUPT' },
      currentStatus,
    );
    const status = lostPermissionContinuation ? 'waiting' : interrupted;
    // Only a run still in progress was cut short; a terminal state also accepts
    // INTERRUPT, and a thread whose result already arrived must keep it.
    if (currentStatus !== 'running' && !lostPermissionContinuation) return;
    log.info('Agent interrupted by runner shutdown', {
      namespace: 'agent',
      threadId,
      from: currentStatus,
      to: status,
    });
    await this.threadManager.updateThread(threadId, {
      status,
      completedAt: new Date().toISOString(),
      ...recoveryReasonUpdate(thread.contextRecoveryReason, lostPermissionContinuation),
    });
    this.emitWSToUser(threadId, thread.userId, 'agent:status', {
      status,
      permissionRecoveryReason: lostPermissionContinuation ? ('runner_lost' as const) : undefined,
    });
  }

  private async handleAgentFailure(threadId: string, errorMessage: string): Promise<void> {
    const run = this.state.runGeneration(threadId);
    log.error('Agent failure', { namespace: 'agent', threadId, error: errorMessage });
    const lostPermissionContinuation = await this.expireStructuredPermission(threadId);
    // Flush debounced update_message buffers so partial assistant text
    // emitted before the failure still lands in the DB.
    flushPendingMessageUpdates();
    this.endRunSpanFn?.(threadId, 'error', errorMessage);
    const thread = await this.threadManager.getThread(threadId);
    if (this.supersededRun(threadId, run, 'failed')) return;
    const userId = thread?.userId;
    const currentStatus = thread?.status ?? 'running';
    const { status: failedStatus } = transitionStatus(
      threadId,
      { type: 'FAIL', error: errorMessage },
      // SAFETY: threads.status is only written from thread state machine results
      // (or the 'running' default above), so the stored string is a ThreadStatus.
      currentStatus as ThreadStatus,
    );
    // A process that exits while waiting for an ACP response has lost its
    // in-memory continuation. Keep that distinct from an ordinary failure so
    // the client offers recovery, never the generic Continue affordance that
    // could be mistaken for approving the expired action.
    const status = lostPermissionContinuation ? 'waiting' : failedStatus;
    await this.threadManager.updateThread(threadId, {
      status,
      completedAt: new Date().toISOString(),
      ...recoveryReasonUpdate(thread?.contextRecoveryReason, lostPermissionContinuation),
    });
    if (this.supersededRun(threadId, run, 'failed')) return;
    this.emitWSToUser(threadId, userId, 'agent:error', { error: errorMessage });
    this.emitWSToUser(threadId, userId, 'agent:status', {
      status,
      permissionRecoveryReason: lostPermissionContinuation ? ('runner_lost' as const) : undefined,
    });
    await this.finishFailedRun(threadId, thread, status, run, errorMessage);
  }

  /**
   * Whether a newer run of the thread started since the event of run `run`
   * (its stop, error or exit) arrived: that event's status and completion
   * belong to the run that ended, never to the one now running.
   */
  private supersededRun(
    threadId: string,
    run: number,
    outcome: 'completed' | 'stopped' | 'failed',
  ): boolean {
    if (this.state.runGeneration(threadId) === run) return false;
    log.info('Ignoring the end of a run a newer run replaced', {
      namespace: 'agent',
      threadId,
      outcome,
    });
    metric('agent.superseded_run_end', 1, { unit: '1', type: 'sum', attributes: { outcome } });
    return true;
  }

  /** Summary + `agent:completed` for a failed run; a recoverable wait gets neither summary. */
  private async finishFailedRun(
    threadId: string,
    thread: Awaited<ReturnType<IThreadManager['getThread']>>,
    status: ThreadStatus,
    run: number,
    error: string,
  ): Promise<void> {
    if (status !== 'waiting') await this.persistChangedFilesSummary(threadId);
    if (thread) {
      // SAFETY: not a checked invariant: `status` is the FAIL transition's result (normally
      // 'failed'; a state that absorbs FAIL keeps its own) or 'waiting' for a lost permission
      // continuation. A value outside the union is forwarded unchanged as the event's label.
      const label = status as 'completed' | 'failed' | 'stopped';
      await this.emitAgentCompleted(threadId, thread, label, run, error);
    }
  }

  /**
   * Expire the thread's live permission request, if any: its continuation is
   * gone (the agent stopped or failed) or abandoned (a new start delivers a
   * follow-up, which every structured provider answers by cancelling it).
   * True when there was one.
   */
  async expireStructuredPermission(threadId: string): Promise<boolean> {
    const pending = this.state.structuredPermissionRequests.get(threadId);
    if (!pending) return false;
    this.state.structuredPermissionRequests.delete(threadId);
    await this.threadManager.expirePendingPermissionRequest?.(pending.requestId);
    return true;
  }

  // ── Queue management ───────────────────────────────────────────

  /** Clean up message queue for a thread */
  clearQueue(threadId: string): void {
    this.messageQueues.delete(threadId);
  }

  /** Clear all queues */
  destroy(): void {
    this.messageQueues.clear();
    threadEventBus.off('agent:completed', this.agentCompletedListener);
    threadEventBus.off('agent:turn-ended', this.agentTurnEndedListener);
  }
}
