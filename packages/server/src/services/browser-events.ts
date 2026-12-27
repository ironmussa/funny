/**
 * Browser event publication facade for the central server.
 * Routes application events to browser clients through the configured sink.
 *
 * Browser delivery uses Socket.IO rooms. Runner presence is derived only from
 * authenticated runner.v2 gRPC control sessions.
 */

import { create, type JsonObject, type JsonValue } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import {
  DeliveryClass,
  DeliveryMetadataSchema,
  LargeResourceReferenceSchema,
  RequestMetadataSchema,
  ResourceKind,
  ResourceReferenceSchema,
  StatusCode,
  StatusSchema,
} from '@funny/shared/browser-v1/common';
import {
  BrowserSessionAgentActionKind,
  BrowserSessionController,
  BrowserSessionFrameCodec,
  type BrowserSessionMessageSchema,
  BrowserSessionPointerKind,
  InteractiveEnvelopeSchema,
} from '@funny/shared/browser-v1/interactive';
import type { Server as SocketIOServer } from 'socket.io';

import { log } from '../lib/logger.js';
import {
  isBigInt,
  isBoolean,
  isNumber,
  isObject,
  isPlainObject,
  isString,
  isSymbol,
} from '../lib/value-guards.js';
import { desktopStreamPublication } from './desktop-stream-frames.js';
import { deviceStreamPublication } from './device-stream-frames.js';
import type {
  BrowserDeliveryClass,
  BrowserEvent,
  BrowserEventSink,
  BrowserPublication,
} from './runner-ports.js';
import {
  SocketIoBrowserEventSink,
  threadPresenceRoom,
  threadStreamRoom,
} from './socketio/browser-event-sink.js';
import { browserV1ResourceStore } from './socketio/browser-v1-resource-store.js';
import { pushAgentResult } from './web-push.js';

export { threadPresenceRoom, threadStreamRoom };

// ── Socket.IO reference ─────────────────────────────────
// Set by socketio.ts after initialization to avoid circular imports

let browserEvents: BrowserEventSink | null = null;
let socketIoBrowserEvents: SocketIoBrowserEventSink | null = null;
/** Per user, the last frame number of each browser session, least recently used first. */
const browserFrameSequences = new Map<string, Map<string, bigint>>();
/** Browser sessions whose frames are numbered at once per user: the runner names them. */
const FRAME_SESSIONS_PER_USER = 64;
/** The longest browser session id a runner may send. */
const MAX_BROWSER_SESSION_ID_LENGTH = 256;
/**
 * Frames up to this size travel inline inside the binary `browser.v1` frame
 * (avoiding HTTP GET round-trips, SHA-256 hashing, and resource-store retention).
 * Larger frames fall back to an authorized HTTP resource reference so the
 * 2 MiB `browser.v1` carrier cap is never exceeded.
 */
const MAX_INLINE_BROWSER_FRAME_BYTES = 1_500_000;

function nextFrameSequence(userId: string, sessionId: string): bigint {
  const sessions = browserFrameSequences.get(userId) ?? new Map<string, bigint>();
  browserFrameSequences.set(userId, sessions);
  const sequence = (sessions.get(sessionId) ?? 0n) + 1n;
  sessions.delete(sessionId);
  sessions.set(sessionId, sequence);
  const [oldest] = sessions.keys();
  if (sessions.size > FRAME_SESSIONS_PER_USER && oldest !== undefined) sessions.delete(oldest);
  return sequence;
}

/** A runner's event stream ended: its browser sessions number their frames from 1 again. */
export function forgetBrowserFrames(userId: string): void {
  browserFrameSequences.delete(userId);
}

export function setIO(io: SocketIOServer): void {
  socketIoBrowserEvents = io ? new SocketIoBrowserEventSink(io) : null;
  browserEvents = socketIoBrowserEvents;
}

export function setBrowserEventSink(sink: BrowserEventSink | null): void {
  browserEvents = sink;
  socketIoBrowserEvents = sink instanceof SocketIoBrowserEventSink ? sink : null;
}

// ── Event relay ─────────────────────────────────────────

/**
 * Relay an event from a runner to all browser clients of a specific user.
 * Uses Socket.IO rooms for delivery.
 */
export function relayToUser(userId: string, event: BrowserEvent): void {
  if (event.type === 'agent:result') {
    void pushAgentResult(userId, event).catch(() => log.warn('Web Push result delivery failed'));
  }
  const terminal = terminalPublication(userId, event);
  if (terminal) {
    browserEvents?.publish(terminal);
    return;
  }
  if (event.type.startsWith('browser-session:')) {
    // Browser-session events travel only as browser.v1; one without a typed
    // mapping is dropped, never sent as a legacy event.
    const browserSession = browserSessionPublication(userId, event);
    if (browserSession) browserEvents?.publish(browserSession);
    else log.warn('Dropping unmapped browser-session event', { type: event.type });
    return;
  }
  if (event.type === 'desktop-session:stream') {
    const frame = desktopStreamPublication(userId, event);
    if (frame) browserEvents?.toUser(userId, frame);
    return;
  }
  if (event.type === 'device-session:stream') {
    const frame = deviceStreamPublication(event);
    if (frame) browserEvents?.toUser(userId, frame);
    return;
  }
  browserEvents?.toUser(userId, event);
}

/** A browser-session result, or a whole result event, as a JSON object for the legacy wire. */
function jsonObject(value: JsonObject | BrowserEvent): JsonObject {
  const normalized = jsonValue(value, new WeakSet<object>());
  return isObject(normalized) && !Array.isArray(normalized) ? normalized : { value: normalized };
}

/**
 * What a browser-session result or event may hold on its way to the legacy JSON
 * wire: JSON itself, plus the values JSON cannot hold, which `jsonValue` turns
 * into JSON (a bigint into text, `undefined` / a function / a symbol into null).
 */
type WireInput =
  | JsonValue
  | BrowserEvent
  | bigint
  | undefined
  | symbol
  | ((...args: never[]) => void)
  | readonly WireInput[]
  | { readonly [key: string]: WireInput };

/** A function value, which has no JSON form. */
function isFunction<T>(value: T): value is Extract<T, (...args: never[]) => void> {
  return typeof value === 'function';
}

function jsonValue(value: WireInput, seen: WeakSet<object>): JsonValue {
  if (value === null || isString(value) || isBoolean(value)) return value;
  if (isNumber(value)) return Number.isFinite(value) ? value : String(value);
  if (isBigInt(value)) return value.toString();
  if (value === undefined || isFunction(value) || isSymbol(value)) return null;
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((entry) => jsonValue(entry, seen));
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, jsonValue(entry, seen)]),
  );
}

/** A runner's browser-session event data: a decoded protobuf `Struct`. */
type BrowserSessionData = JsonObject;

/** The typed browser.v1 payload of one browser-session message. */
type BrowserSessionPayload = NonNullable<
  Parameters<typeof create<typeof BrowserSessionMessageSchema>>[1]
>['payload'];

interface BrowserSessionDelivery {
  deliveryClass: DeliveryClass;
  delivery: BrowserDeliveryClass;
}

/** How one browser-session event travels: its typed payload plus its delivery class. */
interface BrowserSessionMapping extends BrowserSessionDelivery {
  payload: BrowserSessionPayload;
  priority: number;
  coalescingKey?: string;
}

interface BrowserSessionContext {
  userId: string;
  sessionId: string;
  data: BrowserSessionData;
}

type BrowserSessionMapper = (context: BrowserSessionContext) => BrowserSessionMapping;

const SNAPSHOT_RECOVERABLE: BrowserSessionDelivery = {
  deliveryClass: DeliveryClass.SNAPSHOT_RECOVERABLE,
  delivery: 'snapshot-recoverable',
};

/** Latest-state browser-session messages: a newer one replaces a queued older one. */
const COALESCIBLE: BrowserSessionDelivery = {
  deliveryClass: DeliveryClass.COALESCIBLE,
  delivery: 'coalescible',
};

const VOLATILE: BrowserSessionDelivery = {
  deliveryClass: DeliveryClass.VOLATILE,
  delivery: 'volatile',
};

/** Pointer kind name (as the runner sends it) → its protobuf enum value. */
interface PointerKinds {
  [kind: string]: BrowserSessionPointerKind;
}

/** Agent action name (as the runner sends it) → its protobuf enum value. */
interface AgentActionKinds {
  [kind: string]: BrowserSessionAgentActionKind;
}

const POINTER_KINDS: PointerKinds = {
  move: BrowserSessionPointerKind.MOVE,
  click: BrowserSessionPointerKind.CLICK,
  down: BrowserSessionPointerKind.DOWN,
  up: BrowserSessionPointerKind.UP,
};

const AGENT_ACTION_KINDS: AgentActionKinds = {
  click: BrowserSessionAgentActionKind.CLICK,
  double_click: BrowserSessionAgentActionKind.DOUBLE_CLICK,
  hover: BrowserSessionAgentActionKind.HOVER,
  type: BrowserSessionAgentActionKind.TYPE,
  fill: BrowserSessionAgentActionKind.FILL,
  select: BrowserSessionAgentActionKind.SELECT,
  press: BrowserSessionAgentActionKind.PRESS,
  scroll: BrowserSessionAgentActionKind.SCROLL,
  drag: BrowserSessionAgentActionKind.DRAG,
  upload: BrowserSessionAgentActionKind.UPLOAD,
  screenshot: BrowserSessionAgentActionKind.SCREENSHOT,
};

/** A whole pixel, or absent when the runner did not send a number. */
function optionalPixel(value: JsonValue | undefined): number | undefined {
  return isNumber(value) && Number.isFinite(value) ? Math.round(value) : undefined;
}

function agentActionValue(data: BrowserSessionData) {
  return {
    kind: AGENT_ACTION_KINDS[String(data.kind)] ?? BrowserSessionAgentActionKind.UNSPECIFIED,
    x: optionalPixel(data.x),
    y: optionalPixel(data.y),
    toX: optionalPixel(data.toX),
    toY: optionalPixel(data.toY),
    deltaX: optionalPixel(data.deltaX),
    deltaY: optionalPixel(data.deltaY),
    detail: isString(data.detail) ? data.detail.slice(0, 80) : undefined,
  };
}

function viewportOf(value: JsonValue | undefined): { width: number; height: number } | undefined {
  if (!isObject(value) || Array.isArray(value)) return undefined;
  const { width, height } = value;
  if (!isNumber(width) || !isNumber(height)) return undefined;
  return { width: Math.round(width), height: Math.round(height) };
}

function controllerOf(value: JsonValue | undefined): BrowserSessionController {
  if (value === 'agent') return BrowserSessionController.AGENT;
  if (value === 'user') return BrowserSessionController.USER;
  return BrowserSessionController.UNSPECIFIED;
}

function stringOrUndefined(value: JsonValue | undefined): string | undefined {
  return isString(value) ? value : undefined;
}

function numberOrUndefined(value: JsonValue | undefined): number | undefined {
  return isNumber(value) ? value : undefined;
}

/** A snapshot-recoverable mapping at priority 0, unless `overrides` says otherwise. */
function sessionMapping(
  payload: BrowserSessionPayload,
  overrides: Partial<Omit<BrowserSessionMapping, 'payload'>> = {},
): BrowserSessionMapping {
  return { ...SNAPSHOT_RECOVERABLE, priority: 0, ...overrides, payload };
}

/** A latest-state mapping coalesced per session under `browser-<name>:<sessionId>`. */
function coalescedMapping(name: string, sessionId: string, payload: BrowserSessionPayload) {
  return sessionMapping(payload, { ...COALESCIBLE, coalescingKey: `browser-${name}:${sessionId}` });
}

function frameMapping({ userId, sessionId, data }: BrowserSessionContext): BrowserSessionMapping {
  const coalescingKey = `browser-frame:${sessionId}`;
  const encoded = isString(data.data) ? data.data.replace(/^data:[^,]+,/, '') : '';
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.byteLength <= MAX_INLINE_BROWSER_FRAME_BYTES) {
    const sequence = nextFrameSequence(userId, sessionId);
    return sessionMapping(
      {
        case: 'frame',
        value: {
          sequence,
          data: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
          codec: BrowserSessionFrameCodec.JPEG,
          keyframe: true,
        },
      },
      { ...COALESCIBLE, coalescingKey },
    );
  }
  const resource = browserV1ResourceStore.put(userId, bytes, 'image/jpeg');
  if (!resource) {
    const status = create(StatusSchema, {
      code: StatusCode.RESOURCE_EXHAUSTED,
      message: 'Browser frame exceeds the authorized resource budget',
      retryable: true,
    });
    return sessionMapping({ case: 'status', value: status }, { priority: 100, coalescingKey });
  }
  const sequence = nextFrameSequence(userId, sessionId);
  const frame = create(LargeResourceReferenceSchema, {
    resource: create(ResourceReferenceSchema, {
      kind: ResourceKind.HTTP_OBJECT,
      id: resource.id,
      parentId: sessionId,
    }),
    authorizedUrl: `/api/browser-v1/resources/${resource.id}`,
    mediaType: resource.mediaType,
    byteLength: BigInt(resource.bytes.byteLength),
    expiresAt: timestampFromDate(resource.expiresAt),
    entityTag: resource.entityTag,
  });
  return sessionMapping(
    { case: 'frame', value: { sequence, frame } },
    { ...COALESCIBLE, coalescingKey },
  );
}

function dialogValue(value: JsonValue | undefined) {
  if (!value) return undefined;
  const dialog: BrowserSessionData = isPlainObject(value) ? value : {};
  return {
    type: String(dialog.type ?? ''),
    message: String(dialog.message ?? ''),
    defaultValue: stringOrUndefined(dialog.defaultValue),
  };
}

function consoleValue(data: BrowserSessionData) {
  return {
    level: String(data.level ?? ''),
    text: String(data.text ?? ''),
    url: stringOrUndefined(data.url),
    line: numberOrUndefined(data.line),
    column: numberOrUndefined(data.column),
    occurredAtMs: BigInt(isNumber(data.timestamp) ? Math.floor(data.timestamp) : 0),
  };
}

/** Every browser-session event type with a typed browser.v1 mapping. */
const BROWSER_SESSION_MAPPERS = new Map<string, BrowserSessionMapper>([
  ['browser-session:frame', frameMapping],
  [
    'browser-session:ready',
    ({ data }) =>
      sessionMapping({
        case: 'ready',
        value: {
          targetUrl: String(data.url ?? ''),
          viewport: viewportOf(data.viewport),
          controller: controllerOf(data.controller),
          audioMuted: data.audioMuted !== false,
          host: stringOrUndefined(data.host),
          desktopInstanceId: stringOrUndefined(data.desktopInstanceId),
          targetId: stringOrUndefined(data.targetId),
        },
      }),
  ],
  [
    'browser-session:viewport',
    ({ sessionId, data }) =>
      coalescedMapping('viewport', sessionId, {
        case: 'viewport',
        value: viewportOf(data) ?? { width: 0, height: 0 },
      }),
  ],
  [
    'browser-session:navigated',
    ({ sessionId, data }) =>
      coalescedMapping('navigated', sessionId, {
        case: 'navigated',
        value: { url: String(data.url ?? '') },
      }),
  ],
  [
    'browser-session:controller',
    ({ sessionId, data }) =>
      coalescedMapping('controller', sessionId, {
        case: 'controller',
        value: {
          controller: controllerOf(data.controller),
          takeoverRequest: stringOrUndefined(data.takeoverRequest),
        },
      }),
  ],
  [
    'browser-session:dialog',
    ({ data }) =>
      sessionMapping({
        case: 'dialog',
        value: { dialog: dialogValue(data.dialog) },
      }),
  ],
  [
    'browser-session:download',
    ({ data }) =>
      sessionMapping({
        case: 'download',
        value: {
          id: String(data.id ?? ''),
          name: String(data.name ?? ''),
          bytes: BigInt(Math.max(0, Math.floor(numberOrUndefined(data.bytes) ?? 0))),
          outcome: String(data.outcome ?? ''),
          reason: stringOrUndefined(data.reason),
          startedAtMs: BigInt(Math.floor(numberOrUndefined(data.startedAt) ?? 0)),
          endedAtMs:
            numberOrUndefined(data.endedAt) === undefined
              ? undefined
              : BigInt(Math.floor(numberOrUndefined(data.endedAt) ?? 0)),
        },
      }),
  ],
  [
    'browser-session:agent-opened',
    ({ data }) =>
      sessionMapping({
        case: 'agentOpened',
        value: {
          threadId: String(data.threadId ?? ''),
          url: String(data.url ?? ''),
          host: stringOrUndefined(data.host),
          desktopInstanceId: stringOrUndefined(data.desktopInstanceId),
          targetId: stringOrUndefined(data.targetId),
        },
      }),
  ],
  [
    'browser-session:audio',
    ({ sessionId, data }) =>
      coalescedMapping('audio', sessionId, {
        case: 'audio',
        value: { muted: data.muted !== false },
      }),
  ],
  [
    'browser-session:pointer',
    ({ data }) =>
      sessionMapping(
        {
          case: 'pointer',
          value: {
            x: Math.round(Number(data.x) || 0),
            y: Math.round(Number(data.y) || 0),
            kind: POINTER_KINDS[String(data.kind)] ?? BrowserSessionPointerKind.UNSPECIFIED,
          },
        },
        VOLATILE,
      ),
  ],
  [
    'browser-session:agent-action',
    ({ data }) => sessionMapping({ case: 'agentAction', value: agentActionValue(data) }, VOLATILE),
  ],
  [
    'browser-session:result',
    ({ data }) =>
      sessionMapping({
        case: 'result',
        value: { value: jsonObject({ ok: data.ok, value: data.value, error: data.error }) },
      }),
  ],
  [
    'browser-session:console',
    ({ data }) => sessionMapping({ case: 'console', value: consoleValue(data) }, VOLATILE),
  ],
  [
    'browser-session:error',
    ({ data }) =>
      sessionMapping(
        {
          case: 'status',
          value: create(StatusSchema, {
            code: StatusCode.INTERNAL,
            message: isString(data.message) ? data.message : 'Browser session failed',
          }),
        },
        { priority: 100 },
      ),
  ],
  [
    'browser-session:closed',
    ({ userId, sessionId, data }) => {
      // A closed session sends no more frames: forget its frame sequence.
      browserFrameSequences.get(userId)?.delete(sessionId);
      return sessionMapping(
        {
          case: 'close',
          value: {
            reason: String(data.reason ?? 'closed'),
            closeId: isString(data.closeId) ? data.closeId : undefined,
            message: isString(data.message) ? data.message : undefined,
          },
        },
        { priority: 100 },
      );
    },
  ],
]);

function eventData(event: BrowserEvent): BrowserSessionData {
  // SAFETY: a `browser-session:*` event reaches the relay only from a runner
  // (`isRunnerUserEventType`), whose event data is a decoded protobuf Struct.
  return isObject(event.data) ? (event.data as BrowserSessionData) : {};
}

function browserSessionPublication(userId: string, event: BrowserEvent): BrowserPublication | null {
  const { type } = event;
  const mapper = BROWSER_SESSION_MAPPERS.get(type);
  if (!mapper) return null;
  const data = eventData(event);
  const sessionId = isString(data.sessionId) ? data.sessionId : '';
  if (!sessionId || sessionId.length > MAX_BROWSER_SESSION_ID_LENGTH) return null;
  const { payload, deliveryClass, delivery, priority, coalescingKey } = mapper({
    userId,
    sessionId,
    data,
  });
  const requestId = stringOrUndefined(data.requestId);
  return {
    scope: { kind: 'user', userId },
    logicalType: type,
    trafficClass: 'browserSession',
    delivery: { class: delivery, priority, coalescingKey },
    // Evaluation results can contain nested bigint values. Both representations
    // must normalize them before reaching their JSON encoders.
    legacyEvent: type === 'browser-session:result' ? jsonObject(event) : event,
    browserV1Interactive: create(InteractiveEnvelopeSchema, {
      metadata: requestId ? create(RequestMetadataSchema, { requestId }) : undefined,
      delivery: create(DeliveryMetadataSchema, { deliveryClass, priority, coalescingKey }),
      payload: { case: 'browserSession', value: { browserSessionId: sessionId, payload } },
    }),
  };
}

/**
 * The data of a `pty:data` / `pty:exit` / `pty:error` event: the server's
 * terminal dispatcher sends `WSPty*Data` with a bigint output sequence, a
 * runner's agent event a decoded protobuf Struct.
 */
type TerminalEventData = Partial<
  Record<'ptyId' | 'data' | 'sequence' | 'exitCode' | 'error', JsonValue | bigint | Uint8Array>
>;

function terminalPublication(userId: string, event: BrowserEvent): BrowserPublication | null {
  const { type } = event;
  if (type !== 'pty:data' && type !== 'pty:exit' && type !== 'pty:error') return null;
  const data: TerminalEventData =
    // SAFETY: see TerminalEventData; every field it names is read with a type check.
    isObject(event.data) ? (event.data as TerminalEventData) : {};
  const terminalId = isString(data.ptyId) ? data.ptyId : '';
  if (!terminalId) return null;
  const payload =
    // oxlint-disable-next-line anti-slop-effect/prefer-effect-match -- plain literal ternary, not an Effect tagged union
    type === 'pty:data'
      ? {
          case: 'output' as const,
          value: {
            sequence: isBigInt(data.sequence)
              ? data.sequence
              : BigInt(isNumber(data.sequence) ? data.sequence : 0),
            data:
              data.data instanceof Uint8Array
                ? data.data
                : new TextEncoder().encode(isString(data.data) ? data.data : ''),
          },
        }
      : type === 'pty:exit'
        ? {
            case: 'exit' as const,
            value: {
              exitCode: isNumber(data.exitCode) ? data.exitCode : undefined,
            },
          }
        : {
            case: 'error' as const,
            value: {
              status: create(StatusSchema, {
                code: StatusCode.INTERNAL,
                message: isString(data.error) ? data.error : 'Terminal failed',
              }),
            },
          };
  return {
    scope: { kind: 'user', userId },
    logicalType: type,
    trafficClass: 'terminal',
    delivery: { class: 'durable', priority: type === 'pty:data' ? 0 : 100 },
    // Socket.IO's legacy JSON encoder cannot serialize the gRPC uint64 bigint.
    // Keep the exact sequence in protobuf and use a decimal string for JSON.
    legacyEvent: isBigInt(data.sequence)
      ? { ...event, data: { ...event.data, sequence: data.sequence.toString() } }
      : event,
    browserV1Interactive: create(InteractiveEnvelopeSchema, {
      delivery: create(DeliveryMetadataSchema, { deliveryClass: DeliveryClass.DURABLE }),
      payload: { case: 'terminal', value: { terminalId, payload } },
    }),
  };
}

/**
 * Relay an event to all browser clients (broadcast).
 */
export function broadcast(event: BrowserEvent): void {
  browserEvents?.toAll(event);
}

// ── Per-thread rooms (thread-sharing) ───────────────────
//
// Two rooms per shared thread, deliberately separate so the owner never
// double-receives the agent stream:
//   thread:<id>:stream   — joined ONLY by sharees. The agent stream is mirrored
//                          here IN ADDITION to the owner's `user:` room. The
//                          owner is NOT in this room (they get the stream via
//                          `user:`), so no duplicate delivery — important
//                          because some events (e.g. agent:tool_output) append
//                          rather than upsert on the client.
//   thread:<id>:presence — joined by ALL current viewers (owner + sharees) so
//                          everyone sees everyone's avatar. Carries only
//                          presence (awareness) events, never the agent stream.

/** Mirror an in-thread agent event to the sharee-only stream room. */
export function relayToThreadStream(threadId: string, event: BrowserEvent): void {
  browserEvents?.toThreadStream(threadId, event);
}

/**
 * Get all connected browser user IDs.
 * Uses Socket.IO rooms to find user rooms.
 */
export function getConnectedBrowserUserIds(): string[] {
  return socketIoBrowserEvents?.connectedUserIds() ?? [];
}

/** How many browser sockets, and how many distinct users, are connected. */
interface RelayStats {
  browserClients: number;
  browserUsers: number;
}

/**
 * Get stats about connected clients.
 */
export function getRelayStats(): RelayStats {
  const { browserClients, browserUsers } = socketIoBrowserEvents?.stats() ?? {
    browserClients: 0,
    browserUsers: 0,
  };
  return { browserClients, browserUsers };
}
