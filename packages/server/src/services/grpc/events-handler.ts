import type { JsonObject } from '@bufbuild/protobuf';
import { threadIdFromBrowserSessionId } from '@funny/shared';
import { errorMessage } from '@funny/shared/errors';
import { canonicalJson } from '@funny/shared/lib/canonical-json';
import { isRunnerThreadEventType, isRunnerUserEventType } from '@funny/shared/runner-protocol';
import { FailureCode } from '@funny/shared/runner-v2/common';
import { EventDurability } from '@funny/shared/runner-v2/events';
import { sandboxVariantHas } from '@funny/shared/sandbox-variant';
import { z } from 'zod';

import { db } from '../../db/index.js';
import { threadEvents } from '../../db/schema.js';
import { log } from '../../lib/logger.js';
import { forgetBrowserFrames, relayToThreadStream, relayToUser } from '../browser-events.js';
import { canRunnerActOnThread } from '../data-scope.js';
import { ACCOUNT_EVENT, recordAccountUsage } from '../factory/runs/index.js';
import { sandboxThreadOfRunner } from '../runner-scope.js';
import { sandboxVariantOfThread } from '../thread-sandboxes/thread-sandbox-store.js';
import {
  SqlEventReceiptStore,
  type EventReceiptStore,
  type EventScopeIdentity,
} from './event-receipts.js';
import type {
  RunnerGrpcCall,
  RunnerGrpcCallContext,
  RunnerGrpcHandler,
} from './runner-grpc-server.js';
import type { RunnerGrpcSessionRegistry } from './session-registry.js';
import { decodeStruct } from './struct-codec.js';
import { observeRunnerGrpc } from './transport-observability.js';

/** An `EventsRequest` as proto-loader decodes it (`Struct` payloads still in wire form). */
interface WireRequest {
  session?: { sessionEpoch?: string | number | bigint };
  scope?: { threadId?: string; executionId?: string };
  sequence?: string | number | bigint;
  event?: {
    eventType?: string;
    data?: JsonObject;
    durability?: number;
    occurredAt?: { seconds?: string | number | bigint; nanos?: number };
  };
  gap?: {
    requestedSequence?: string | number | bigint;
    earliestAvailableSequence?: string | number | bigint;
    reason?: string;
  };
  userEvent?: { eventType?: string; data?: JsonObject };
}

/** An unscoped transient event for the runner owner (`EventsRequest.user_event`). */
export interface RunnerUserEvent {
  type: string;
  threadId: '';
  data: JsonObject;
}

export interface AcceptedAgentEvent {
  scope: EventScopeIdentity;
  sequence: bigint;
  eventType: string;
  data: JsonObject;
  durability: number;
  occurredAt?: { seconds?: string | number | bigint; nanos?: number };
}

export interface EventGapNotice {
  scope: EventScopeIdentity;
  requestedSequence: bigint;
  earliestAvailableSequence: bigint;
  reason: string;
}

/** A sandbox runner: its one thread, and whether the stored variant has a desktop. */
export interface RunnerSandbox {
  threadId: string;
  desktop: boolean;
}

export interface EventsHandlerOptions {
  receipts?: EventReceiptStore;
  applyEvent?: (context: RunnerGrpcCallContext, event: AcceptedAgentEvent) => Promise<void>;
  resynchronizeThread?: (context: RunnerGrpcCallContext, gap: EventGapNotice) => Promise<void>;
  publishEvent?: (context: RunnerGrpcCallContext, event: AcceptedAgentEvent) => void;
  /** May this runner emit events for `threadId`? (owner + project scope) */
  authorizeThread?: (context: RunnerGrpcCallContext, threadId: string) => Promise<boolean>;
  /** The sandbox this runner is, or null for any other runner. */
  sandboxOf?: (context: RunnerGrpcCallContext) => Promise<RunnerSandbox | null>;
  publishUserEvent?: (userId: string, event: RunnerUserEvent) => void;
  /** Frames handled at once on one stream before it is paused (default 256). */
  maxInFlight?: number;
}

/** How long a thread authorization is reused for user events on one stream. */
const USER_EVENT_THREAD_AUTH_TTL_MS = 60_000;
/** Threads whose user-event authorization one stream keeps at most. */
const USER_EVENT_THREAD_AUTH_MAX = 1_000;
/**
 * Frames one stream handles at once. At it the call is paused (grpc-js stops
 * reading, so HTTP/2 flow control pushes back on the runner) until half of
 * them are done, instead of starting an unbounded number of tasks.
 */
const DEFAULT_MAX_IN_FLIGHT = 256;

function defaultAuthorizeThread(context: RunnerGrpcCallContext, threadId: string) {
  return canRunnerActOnThread(context.principal.runnerId, context.principal.userId, threadId);
}

/**
 * A thread's event as the people it is shared with get it: without the owner's
 * folders, whose paths are not theirs to see and which their client does not know.
 */
function forSharees<Event extends { data: JsonObject }>(event: Event): Event {
  if (!('checkouts' in event.data)) return event;
  const { checkouts: _, ...data } = event.data;
  return { ...event, data };
}

function defaultPublishEvent(context: RunnerGrpcCallContext, event: AcceptedAgentEvent): void {
  const browserEvent = {
    type: event.eventType,
    threadId: event.scope.threadId,
    data: event.data,
  };
  if (context.principal.userId) relayToUser(context.principal.userId, browserEvent);
  relayToThreadStream(event.scope.threadId, forSharees(browserEvent));
}

/**
 * Keep the provider usage an account event reports, which an issue factory's
 * admissions look at. The user comes from the runner's credential, never from
 * the event. A sandbox's word is not taken, since others may work in it: the LLM
 * proxy reads the usage of its agents from the provider's own answers.
 */
async function keepAccountUsage(
  { principal: { userId } }: RunnerGrpcCallContext,
  event: AcceptedAgentEvent,
  ownSandbox: () => Promise<RunnerSandbox | null>,
): Promise<void> {
  if (!userId || event.eventType !== ACCOUNT_EVENT) return;
  try {
    if ((await ownSandbox()) !== null) return;
  } catch (error) {
    // Not known whether it is a sandbox: the next reading is asked again.
    log.warn('An account usage reading was left out', {
      namespace: 'runner-grpc',
      userId,
      error: errorMessage(error),
    });
    return;
  }
  await recordAccountUsage(userId, event.data, event.occurredAt);
}

/** A wire uint64: the protobuf codec gives a bigint or string, the JSON codec a string or number. */
type WireUnsigned = string | number | bigint;

function parseUnsigned(value: WireUnsigned | undefined): bigint | null {
  if (value === undefined) return null;
  try {
    // BigInt throws on a string it cannot convert; the catch below maps that to null.
    const parsed = BigInt(value);
    return parsed >= 0n && parsed <= BigInt(Number.MAX_SAFE_INTEGER) ? parsed : null;
  } catch {
    return null;
  }
}

function requestKind(request: WireRequest): 'event' | 'gap' | undefined {
  if (request.event) return 'event';
  if (request.gap) return 'gap';
  return undefined;
}

/** The envelope fields every `EventsResponse` carries. */
interface EventsResponseBase {
  session: { sessionEpoch: string };
  scope: EventScopeIdentity | undefined;
}

function responseBase(epoch: bigint, scope?: EventScopeIdentity): EventsResponseBase {
  return {
    session: { sessionEpoch: epoch.toString() },
    scope: scope ?? undefined,
  };
}

/**
 * Whether the default `applyEvent` stores this event. Only terminal events
 * (`agent:result`, `agent:error`): the factory reads `agent:error` back, and
 * nothing reads the other agent events (tool calls, tool output, context
 * usage, ...). Messages and tool calls have their own tables, the timeline
 * leaves runner agent events out, and duplicates are refused by the receipt
 * sequence, not by these rows. Storing every durable event filled
 * `thread_events` at ~15 MB a day, one transaction per event.
 */
export function storesAgentEvent(durability: number): boolean {
  return durability >= EventDurability.TERMINAL;
}

async function defaultApplyEvent(
  context: RunnerGrpcCallContext,
  event: AcceptedAgentEvent,
): Promise<void> {
  // Other events need sequencing but not central persistence. Terminal events
  // are inserted in the same database transaction as receipt advancement,
  // using a deterministic ID for crash-safe duplicate handling.
  if (!storesAgentEvent(event.durability)) return;
  await db
    .insert(threadEvents)
    .values({
      id: `grpc:${context.principal.runnerId}:${event.scope.executionId}:${event.sequence}`,
      threadId: event.scope.threadId,
      eventType: event.eventType,
      data: canonicalJson(event.data),
      createdAt: new Date().toISOString(),
    })
    .onConflictDoNothing({ target: threadEvents.id });
}

async function defaultSandboxOf(context: RunnerGrpcCallContext): Promise<RunnerSandbox | null> {
  const threadId = await sandboxThreadOfRunner(context.principal.runnerId);
  if (threadId === null) return null;
  // The stored variant, never what the runner says of itself.
  const variant = await sandboxVariantOfThread(threadId);
  if (variant.isErr()) throw new Error(variant.error);
  return { threadId, desktop: sandboxVariantHas(variant.value, 'desktop') };
}

/**
 * One stream's reads of which sandbox its runner is, shared for a while: a live
 * desktop sends many frames a second. A failed read is not kept, and drops the event.
 */
function sandboxReader(read: () => Promise<RunnerSandbox | null>) {
  let last: { at: number; value: Promise<RunnerSandbox | null> } | undefined;
  return (): Promise<RunnerSandbox | null> => {
    if (last && Date.now() - last.at < USER_EVENT_THREAD_AUTH_TTL_MS) return last.value;
    const value = read();
    last = { at: Date.now(), value };
    value.catch(() => {
      last = undefined;
    });
    return value;
  };
}

const threadIdField = z.string().min(1).optional().catch(undefined);
/** Where an event's data names a thread. */
const namedThreadsSchema = z.object({
  threadId: threadIdField,
  sessionId: threadIdField,
  statuses: z
    .array(z.object({ threadId: threadIdField }))
    .optional()
    .catch(undefined),
});

/** Every thread an event's data names: its own, its browser session's and its git statuses'. */
function threadsNamedBy(data: JsonObject): string[] {
  const { threadId, sessionId, statuses = [] } = namedThreadsSchema.parse(data);
  const ids = [
    threadId,
    sessionId && threadIdFromBrowserSessionId(sessionId),
    ...statuses.map((status) => status.threadId),
  ];
  return [...new Set(ids.filter((id): id is string => Boolean(id)))];
}

/** What any sandbox may send: its own thread's browser and an activity's progress. */
function mayComeFromAnySandbox(type: string, threadIds: readonly string[]): boolean {
  if (type.startsWith('browser-session:')) return threadIds.length > 0;
  return type === 'activity:progress';
}

/**
 * A sandbox with a desktop also shows that desktop, named by its own thread: an
 * event that names none would draw on the panel of its owner's own desktop. No
 * device or clone of its owner's ever comes from a sandbox.
 */
function maySendDesktop(
  type: string,
  threadIds: readonly string[],
  sandbox: RunnerSandbox,
): boolean {
  if (!type.startsWith('desktop-session:') || !sandbox.desktop) return false;
  return threadIds.length === 1 && threadIds[0] === sandbox.threadId;
}

class ThreadResynchronizationDenied extends Error {}

async function defaultResynchronizeThread(
  context: RunnerGrpcCallContext,
  gap: EventGapNotice,
): Promise<void> {
  if (!(await defaultAuthorizeThread(context, gap.scope.threadId))) {
    throw new ThreadResynchronizationDenied();
  }
  const event = {
    type: 'thread:updated',
    threadId: gap.scope.threadId,
    data: { resync: true },
  };
  if (context.principal.userId) relayToUser(context.principal.userId, event);
  relayToThreadStream(gap.scope.threadId, event);
}

/** One frame of an execution, and how to refuse it. */
interface EventTurn {
  epoch: bigint;
  scope: EventScopeIdentity;
  sequence: bigint;
  sendFailure: (code: FailureCode, message: string) => void;
}

/**
 * Runs the work of each execution one at a time, in the order it is asked for.
 * The checks before a receipt take a varying time: without turns an event could
 * overtake the one before it, and a receipt refuses every event that does not
 * follow the last one. Executions do not wait for each other.
 */
function createTurns(): (executionId: string, work: () => Promise<void>) => Promise<void> {
  const turns = new Map<string, Promise<void>>();
  return async (executionId, work) => {
    const previous = turns.get(executionId);
    const current = previous ? previous.catch(() => {}).then(work) : work();
    turns.set(executionId, current);
    try {
      await current;
    } finally {
      if (turns.get(executionId) === current) turns.delete(executionId);
    }
  };
}

/**
 * Pauses the stream while too many frames are being handled. Tasks still start
 * in arrival order: a pause only delays the next `data`.
 */
function createFrameTracker(
  call: RunnerGrpcCall,
  maxInFlight: number,
  isClosed: () => boolean,
): (task: Promise<unknown>) => void {
  let inFlight = 0;
  let paused = false;
  return (task) => {
    inFlight += 1;
    if (!paused && inFlight >= maxInFlight) {
      paused = true;
      call.pause();
    }
    void task.finally(() => {
      inFlight -= 1;
      if (paused && inFlight <= Math.floor(maxInFlight / 2)) {
        paused = false;
        if (!isClosed()) call.resume();
      }
    });
  };
}

/** The range a gap names, or null when it is not a range of sequences. */
function gapRange(gap: WireRequest['gap']) {
  const requestedSequence = parseUnsigned(gap?.requestedSequence);
  const earliestAvailableSequence = parseUnsigned(gap?.earliestAvailableSequence);
  if (!requestedSequence || !earliestAvailableSequence) return null;
  if (earliestAvailableSequence <= requestedSequence) return null;
  return { requestedSequence, earliestAvailableSequence };
}

export function createEventsHandler(
  sessions: RunnerGrpcSessionRegistry,
  options: EventsHandlerOptions = {},
): RunnerGrpcHandler {
  const receipts = options.receipts ?? new SqlEventReceiptStore();
  const applyEvent = options.applyEvent ?? defaultApplyEvent;
  const resynchronizeThread = options.resynchronizeThread ?? defaultResynchronizeThread;
  const publishEvent = options.publishEvent ?? defaultPublishEvent;
  const authorizeThread = options.authorizeThread ?? defaultAuthorizeThread;
  const publishUserEvent = options.publishUserEvent ?? relayToUser;
  const sandboxOf = options.sandboxOf ?? defaultSandboxOf;
  const maxInFlight = Math.max(1, options.maxInFlight ?? DEFAULT_MAX_IN_FLIGHT);

  return (call: RunnerGrpcCall, context: RunnerGrpcCallContext) => {
    let closed = false;
    // Screencast frames of a thread session arrive many times per second:
    // authorize their thread once per minute per stream, not per frame.
    const threadAuthorizations = new Map<string, { at: number; allowed: Promise<boolean> }>();
    const userEventThreadAllowed = (threadId: string): Promise<boolean> => {
      const cached = threadAuthorizations.get(threadId);
      if (cached && Date.now() - cached.at < USER_EVENT_THREAD_AUTH_TTL_MS) return cached.allowed;
      const allowed = authorizeThread(context, threadId).catch(() => false);
      // Bounded: a long-lived stream sees many threads; past the cap the cache restarts.
      if (threadAuthorizations.size >= USER_EVENT_THREAD_AUTH_MAX) threadAuthorizations.clear();
      threadAuthorizations.set(threadId, { at: Date.now(), allowed });
      return allowed;
    };
    const ownSandbox = sandboxReader(() => sandboxOf(context));
    const allThreadsAllowed = async (threadIds: readonly string[]): Promise<boolean> =>
      (await Promise.all(threadIds.map(userEventThreadAllowed))).every(Boolean);
    // Relay to the runner owner only; nothing is persisted, sequenced or
    // acknowledged. A thread named in the payload, or by its browser session,
    // must be one this runner may act on, so a runner cannot address its
    // owner's other threads. A sandbox has no other session and no device.
    const relayUserEvent = async (userEvent: NonNullable<WireRequest['userEvent']>) => {
      const userId = context.principal.userId;
      const type = userEvent.eventType ?? '';
      if (!userId || !isRunnerUserEventType(type)) return;
      const data = decodeStruct(userEvent.data);
      const threadIds = threadsNamedBy(data);
      if (!(await allThreadsAllowed(threadIds))) return;
      if (!mayComeFromAnySandbox(type, threadIds)) {
        const machine = await ownSandbox();
        if (machine && !maySendDesktop(type, threadIds, machine)) return;
      }
      publishUserEvent(userId, { type, threadId: '', data });
    };
    const close = () => {
      closed = true;
      if (context.principal.userId) forgetBrowserFrames(context.principal.userId);
    };
    call.once('cancelled', close);
    call.once('close', close);
    call.once('error', close);

    const writeGap = (
      { epoch, scope }: EventTurn,
      status: 'gap' | 'out_of_order',
      gap: Omit<EventGapNotice, 'scope'>,
      gapSize: bigint,
    ): void => {
      if (closed) return;
      call.write({
        ...responseBase(epoch, scope),
        gap: {
          requestedSequence: gap.requestedSequence.toString(),
          earliestAvailableSequence: gap.earliestAvailableSequence.toString(),
          reason: gap.reason,
        },
      });
      observeRunnerGrpc({
        event: 'event-gap',
        streamClass: 'events',
        status,
        runnerId: context.principal.runnerId,
        sessionEpoch: epoch,
        gapSize: Number(gapSize),
      });
    };

    // The runner no longer has part of an execution's events.
    const answerGap = async (turn: EventTurn, wireGap: WireRequest['gap']): Promise<void> => {
      const { scope, sendFailure } = turn;
      const range = gapRange(wireGap);
      if (!range) {
        return sendFailure(FailureCode.INVALID_ARGUMENT, 'event gap sequence range is invalid');
      }
      const reason = wireGap?.reason ?? 'event replay history is unavailable';
      const gap = { scope, ...range, reason };
      try {
        await receipts.resynchronize(
          {
            runnerId: context.principal.runnerId,
            scope,
            missingThroughSequence: gap.earliestAvailableSequence - 1n,
          },
          () => resynchronizeThread(context, gap),
        );
      } catch (error) {
        if (!(error instanceof ThreadResynchronizationDenied)) throw error;
        return sendFailure(FailureCode.PERMISSION_DENIED, 'event scope is not authorized');
      }
      writeGap(turn, 'gap', gap, gap.earliestAvailableSequence - gap.requestedSequence);
    };

    // Whether an event may leave the server: a type a thread has, naming only
    // threads this runner may act on.
    const mayRelay = async (event: AcceptedAgentEvent): Promise<boolean> => {
      const relayed =
        isRunnerThreadEventType(event.eventType) &&
        (await allThreadsAllowed(threadsNamedBy(event.data)));
      if (!relayed) {
        log.warn('Dropped a runner event outside its thread', {
          namespace: 'runner-grpc',
          runnerId: context.principal.runnerId,
          threadId: event.scope.threadId,
          eventType: event.eventType,
        });
      }
      return relayed;
    };

    const acknowledge = ({ epoch, scope }: EventTurn, highest: bigint): void => {
      if (closed) return;
      call.write({
        ...responseBase(epoch, scope),
        accepted: { highestContiguousSequence: highest.toString() },
      });
      observeRunnerGrpc({
        event: 'event-receipt',
        streamClass: 'events',
        status: 'ok',
        runnerId: context.principal.runnerId,
        sessionEpoch: epoch,
      });
    };

    // The receipts stored together are acknowledged once: the last covers the others.
    const answered = new WeakSet<Promise<bigint>>();
    const acknowledgeWhenStored = (turn: EventTurn, stored: Promise<bigint>): void => {
      if (answered.has(stored)) return;
      answered.add(stored);
      void stored.then((highest) => acknowledge(turn, highest));
    };

    const answerEvent = async (
      turn: EventTurn,
      wireEvent: NonNullable<WireRequest['event']>,
      authorization: Promise<boolean>,
    ): Promise<void> => {
      const { scope, sequence } = turn;
      // Never persist or relay an event for a thread the runner may not act on:
      // another user's thread, or a project outside its scope
      // (project-runner-binding).
      if (!(await authorization)) {
        return turn.sendFailure(FailureCode.PERMISSION_DENIED, 'event scope is not authorized');
      }
      const event: AcceptedAgentEvent = {
        scope,
        sequence,
        eventType: wireEvent.eventType ?? '',
        data: decodeStruct(wireEvent.data),
        durability: wireEvent.durability ?? 0,
        occurredAt: wireEvent.occurredAt ?? undefined,
      };
      // Its receipt still advances, so the events after it are not held back.
      const relayed = await mayRelay(event);
      const result = await receipts.accept(
        {
          runnerId: context.principal.runnerId,
          scope,
          sequence,
          // The default applyEvent writes only what storesAgentEvent keeps;
          // a custom one keeps the transactional path.
          durable: storesAgentEvent(event.durability) || options.applyEvent !== undefined,
        },
        async () => {
          if (relayed) await applyEvent(context, event);
        },
      );
      if (result.kind === 'accepted' && relayed) {
        publishEvent(context, event);
        await keepAccountUsage(context, event, ownSandbox);
      }
      const highest = result.highestContiguousSequence;
      if (result.kind === 'out_of_order') {
        const reason = 'event sequence is not contiguous';
        const gap = {
          requestedSequence: sequence,
          earliestAvailableSequence: highest + 1n,
          reason,
        };
        return writeGap(turn, 'out_of_order', gap, sequence - highest);
      }
      if (result.stored) return acknowledgeWhenStored(turn, result.stored);
      acknowledge(turn, highest);
    };

    const inTurn = createTurns();

    const track = createFrameTracker(call, maxInFlight, () => closed);

    call.on('data', (request: WireRequest) => {
      if (request.userEvent) {
        // Unscoped and unacknowledged: an inactive session's events are dropped.
        const epoch = parseUnsigned(request.session?.sessionEpoch) ?? 0n;
        if (sessions.isActive(context.principal.runnerId, epoch)) {
          track(relayUserEvent(request.userEvent).catch(() => {}));
        }
        return;
      }
      track(
        (async () => {
          const epoch = parseUnsigned(request.session?.sessionEpoch) ?? 0n;
          const scope =
            request.scope?.threadId && request.scope.executionId
              ? { threadId: request.scope.threadId, executionId: request.scope.executionId }
              : undefined;
          const sendFailure = (code: FailureCode, message: string, retryable = false) => {
            if (!closed) {
              call.write({
                ...responseBase(epoch, scope),
                failure: { code, message, retryable },
              });
            }
          };

          if (!sessions.isActive(context.principal.runnerId, epoch)) {
            sendFailure(FailureCode.UNAVAILABLE, 'runner session is not active', true);
            return;
          }
          if (!scope) {
            sendFailure(
              FailureCode.INVALID_ARGUMENT,
              'event thread and execution IDs are required',
            );
            return;
          }
          const sequence = parseUnsigned(request.sequence);
          if (sequence === null || sequence === 0n) {
            sendFailure(FailureCode.INVALID_ARGUMENT, 'event sequence must be a positive integer');
            return;
          }

          const kind = requestKind(request);
          // Asked at once, so waiting for a turn below costs no time.
          const authorization =
            kind === 'event' && request.event?.eventType
              ? authorizeThread(context, scope.threadId)
              : undefined;
          // A failure is answered in its turn, where it is awaited.
          authorization?.catch(() => {});
          const turn = { epoch, scope, sequence, sendFailure };
          await inTurn(scope.executionId, async () => {
            if (kind === 'gap') return answerGap(turn, request.gap);
            if (!request.event?.eventType || !authorization) {
              return sendFailure(
                FailureCode.INVALID_ARGUMENT,
                'an agent event or replay gap is required',
              );
            }
            await answerEvent(turn, request.event, authorization);
          });
        })().catch(() => {
          if (!closed) {
            call.write({
              failure: {
                code: FailureCode.INTERNAL,
                message: 'event could not be durably accepted',
                retryable: true,
              },
            });
          }
        }),
      );
    });
  };
}
