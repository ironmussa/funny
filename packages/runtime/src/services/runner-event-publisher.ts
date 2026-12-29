import type { JsonObject } from '@bufbuild/protobuf';
import type { WSEvent } from '@funny/shared';
import { isRunnerUserEventType } from '@funny/shared/runner-protocol';
import { FailureCode } from '@funny/shared/runner-v2/common';
import { EventDurability } from '@funny/shared/runner-v2/events';
import { nanoid } from 'nanoid';

import { log } from '../lib/logger.js';
import {
  EventReceiptSequenceError,
  EventScopeMissingError,
  GrpcEventReplayStore,
  type GrpcEventScope,
  type GrpcReplayEvent,
} from './grpc-event-replay-store.js';
import type { RunnerGrpcWireMessage } from './grpc-runner-client.js';

export interface RunnerEventSender {
  send(name: 'events', message: RunnerGrpcWireMessage): boolean;
}

export function runnerEventDurability(event: WSEvent): EventDurability {
  if (event.type === 'agent:result' || event.type === 'agent:error') {
    return EventDurability.TERMINAL;
  }
  // What the agent is producing now is stale a second later: not worth a
  // durable slot in the replay store.
  if (event.type === 'agent:activity') return EventDurability.TRANSIENT;
  return event.type.startsWith('agent:') ? EventDurability.DURABLE : EventDurability.TRANSIENT;
}

/** Executions whose stored events are sent again at a time after a reconnect. */
const REPLAY_BATCH_SCOPES = 100;

/** Publishes replayable application events and applies server receipts. */
export class RunnerEventPublisher {
  private readonly executions = new Map<string, { executionId: string; persisted: boolean }>();
  /** Non-terminal executions this process superseded on `agent:init` and may safely sweep once settled. */
  private readonly retiredExecutions = new Set<string>();
  /** Executions replayed in this session, so each is sent once per session. */
  private readonly replayed = new Set<string>();
  /**
   * Replayed executions of the current batch the server has not finished
   * answering, with the last sequence sent for each.
   */
  private readonly awaiting = new Map<string, bigint>();
  /** The sequence each refused execution was last sent again from, in this session. */
  private readonly resentFrom = new Map<string, bigint>();
  /** Like `awaiting`, for refused executions that are not part of a batch. */
  private readonly resending = new Map<string, bigint>();
  /** Whether the server enabled `RUNNER_CAPABILITY_USER_EVENTS` this session. */
  private userEventsEnabled = false;

  constructor(
    private readonly sender: RunnerEventSender,
    private readonly store: GrpcEventReplayStore = new GrpcEventReplayStore(),
  ) {}

  resumeCursors() {
    return this.store.resumeCursors();
  }

  publish(event: WSEvent): void {
    const threadId = event.threadId;
    if (!threadId) {
      this.publishUserEvent(event);
      return;
    }
    const existing = this.executions.get(threadId);
    if (event.type === 'agent:init' || !existing) {
      if (existing) this.retiredExecutions.add(existing.executionId);
      this.executions.set(threadId, { executionId: nanoid(), persisted: false });
    }
    let entry = this.executions.get(threadId)!;
    const durability = runnerEventDurability(event);
    // SAFETY: every WS event payload is a plain JSON object: it is what the
    // browser receives as JSON, and the server reads it back as a Struct.
    const data = event.data as JsonObject;
    let stored: GrpcReplayEvent;
    try {
      stored = this.store.append({
        scope: { threadId, executionId: entry.executionId },
        eventType: event.type,
        data,
        durability,
        requireExisting: entry.persisted,
      });
    } catch (error) {
      if (!(error instanceof EventScopeMissingError)) throw error;
      const nextExecutionId = nanoid();
      log.warn('Rotating event execution after its replay scope disappeared', {
        namespace: 'runner-grpc',
        threadId,
        previousExecutionId: entry.executionId,
        executionId: nextExecutionId,
      });
      entry = { executionId: nextExecutionId, persisted: false };
      this.executions.set(threadId, entry);
      stored = this.store.append({
        scope: { threadId, executionId: entry.executionId },
        eventType: event.type,
        data,
        durability,
      });
    }
    entry.persisted = true;
    this.send(stored);
    if (stored.durability === EventDurability.TERMINAL) this.executions.delete(threadId);
  }

  /**
   * Drop the stored rows of executions that are closed and fully acknowledged.
   * Without this a long-lived runner keeps one row per execution it ever ran.
   */
  sweepSettledExecutions(): number {
    const openIds = new Set([...this.executions.values()].map((entry) => entry.executionId));
    const dropped = this.store.dropClosedSettledScopes(openIds, this.retiredExecutions);
    if (this.retiredExecutions.size > 0) {
      const pending = new Set(this.store.resumeCursors().map((cursor) => cursor.executionId));
      for (const executionId of this.retiredExecutions) {
        if (!pending.has(executionId)) this.retiredExecutions.delete(executionId);
      }
    }
    return dropped;
  }

  /** Apply the capabilities the server enabled in its hello. */
  setUserEventsEnabled(enabled: boolean): void {
    this.userEventsEnabled = enabled;
  }

  /**
   * Unscoped events for the runner owner (browser-session frames, panel
   * state): sent once, never stored or replayed. Dropped when the server did
   * not enable user events or the type is not allowed.
   */
  private publishUserEvent(event: WSEvent): void {
    if (!this.userEventsEnabled || !isRunnerUserEventType(event.type)) return;
    this.sender.send('events', {
      userEvent: { eventType: event.type, data: event.data ?? {} },
    });
  }

  activated(): void {
    this.replayed.clear();
    this.awaiting.clear();
    this.resentFrom.clear();
    this.resending.clear();
    this.replayNext();
  }

  /**
   * Send the stored events of the next executions. The following batch goes
   * out when the server has answered this one, so a long backlog reaches the
   * server in steps instead of the first batch only.
   */
  private replayNext(): void {
    const batch = this.store
      .pendingScopes(this.replayed.size + REPLAY_BATCH_SCOPES)
      .filter((scope) => !this.replayed.has(scope.executionId))
      .slice(0, REPLAY_BATCH_SCOPES);
    for (const scope of batch) {
      this.replayed.add(scope.executionId);
      this.awaiting.set(scope.executionId, 0n);
      this.replayPage(scope, 0n);
    }
  }

  /**
   * Send the stored events of one execution after `afterSequence`, one page at
   * a time. Returns false when there is none left.
   */
  private replayPage(
    scope: GrpcEventScope,
    afterSequence: bigint,
    inFlight = this.awaiting,
  ): boolean {
    const page = this.store.replay(scope, afterSequence);
    if (!page.historyAvailable) {
      this.sender.send('events', {
        // Only the wire fields: a pending scope also carries `earliestSequence`,
        // a bigint the protobuf JSON encoder cannot serialize.
        scope: { threadId: scope.threadId, executionId: scope.executionId },
        sequence: String(page.earliestAvailableSequence),
        gap: {
          requestedSequence: '1',
          earliestAvailableSequence: String(page.earliestAvailableSequence),
          reason: 'runner replay history was pruned',
        },
      });
    }
    for (const event of page.events) this.send(event);
    const last = page.events.at(-1);
    if (!last) return false;
    inFlight.set(scope.executionId, last.sequence);
    return true;
  }

  /** Where the page in flight of an execution is kept: its batch, or the refused ones. */
  private inFlightOf(scope: GrpcEventScope): Map<string, bigint> {
    return this.awaiting.has(scope.executionId) ? this.awaiting : this.resending;
  }

  /** Apply an accepted receipt; true while a replayed page is still in flight. */
  private applyAccepted(scope: GrpcEventScope, highest: bigint): boolean {
    try {
      this.store.acknowledge(scope, highest);
    } catch (error) {
      if (!(error instanceof EventReceiptSequenceError)) throw error;
      this.discardSuperseded(scope, highest);
      return false;
    }
    // An execution being replayed has more stored events than one page: wait
    // for the page in flight, then send the next one in the same session.
    const inFlight = this.inFlightOf(scope);
    const lastSent = inFlight.get(scope.executionId);
    if (lastSent === undefined) return false;
    return highest < lastSent || this.replayPage(scope, highest, inFlight);
  }

  /**
   * The server already accepted sequences past our local log (for example
   * after an execution's scope was swept and restarted at 1). Replaying these
   * events can never advance the server cursor, so discard them and drop any
   * live in-memory scope instead of crashing the events stream.
   */
  private discardSuperseded(scope: GrpcEventScope, highest: bigint): void {
    const discarded = this.store.discardPending(scope);
    const wasOpen = this.executions.get(scope.threadId)?.executionId === scope.executionId;
    if (wasOpen) this.executions.delete(scope.threadId);
    if (discarded === 0 && !wasOpen) return;
    log.warn('Discarding runner events superseded by a higher server receipt', {
      namespace: 'runner-grpc',
      threadId: scope.threadId,
      executionId: scope.executionId,
      highestContiguousSequence: String(highest),
      discarded,
    });
  }

  /**
   * The server refused an event because one before it is missing. It refuses
   * every later event of the execution too, so send them again from the one it
   * expects: otherwise the rest of the turn, the agent's answer included, only
   * reaches the browser when the page is loaded again.
   *
   * Each event already on its way is refused with the same expected sequence,
   * and is answered by the first resend. False when nothing is left to wait for.
   */
  private resendRefused(
    scope: GrpcEventScope,
    gap: NonNullable<RunnerGrpcWireMessage['gap']>,
  ): boolean {
    const refused = BigInt(gap.requestedSequence ?? 0);
    const expected = BigInt(gap.earliestAvailableSequence ?? 0);
    // The answer to our own gap (pruned history) names a later sequence instead.
    if (expected === 0n || expected > refused) return false;
    const inFlight = this.inFlightOf(scope);
    if (expected > (this.resentFrom.get(scope.executionId) ?? 0n)) {
      this.resentFrom.set(scope.executionId, expected);
      log.warn('Sending runner events again after the server refused one', {
        namespace: 'runner-grpc',
        threadId: scope.threadId,
        executionId: scope.executionId,
        expectedSequence: String(expected),
        refusedSequence: String(refused),
      });
      return this.replayPage(scope, expected - 1n, inFlight);
    }
    return refused < (inFlight.get(scope.executionId) ?? 0n);
  }

  /** Apply the server's answer; whether nothing of the execution is on its way any more. */
  private settles(scope: GrpcEventScope, message: RunnerGrpcWireMessage): boolean {
    if (message.accepted) {
      return !this.applyAccepted(scope, BigInt(message.accepted.highestContiguousSequence ?? 0));
    }
    if (message.gap) return !this.resendRefused(scope, message.gap);
    // A failure the server may lift (session not active yet) keeps the events.
    if (!message.failure || message.failure.retryable === true) return false;
    // The thread was deleted or is out of this runner's scope: the server
    // will never accept these events, and keeping them replays them forever.
    if (message.failure.code === FailureCode.PERMISSION_DENIED) this.store.discardPending(scope);
    return true;
  }

  receiveReceipt(message: RunnerGrpcWireMessage): void {
    if (!message.scope) return;
    const scope = {
      threadId: String(message.scope.threadId),
      executionId: String(message.scope.executionId),
    };
    if (!this.settles(scope, message)) return;
    this.resending.delete(scope.executionId);
    if (this.awaiting.delete(scope.executionId) && this.awaiting.size === 0) this.replayNext();
  }

  shutdown(): void {
    this.executions.clear();
    this.retiredExecutions.clear();
    this.replayed.clear();
    this.awaiting.clear();
    this.resentFrom.clear();
    this.resending.clear();
    this.store.close();
  }

  private send(event: GrpcReplayEvent): void {
    this.sender.send('events', {
      scope: event.scope,
      sequence: String(event.sequence),
      event: {
        eventType: event.eventType,
        data: event.data,
        durability: event.durability,
        occurredAt: event.occurredAt,
      },
    });
  }
}
