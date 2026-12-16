import {
  BrowserSessionAgentActionKind,
  BrowserSessionController,
  BrowserSessionPointerKind,
  type BrowserSessionMessage,
} from '@funny/shared/browser-v1/interactive';
import type { JsonPrimitive } from '@funny/shared/json';

/** A JSON-like event value whose unset optional fields stay undefined. */
type EventValue = JsonPrimitive | undefined | EventValue[] | { [field: string]: EventValue };

/** A browser-session event as the panel handlers expect it (`dispatchBrowserSessionEvent`). */
export interface BrowserSessionRealtimeEvent {
  type: `browser-session:${string}`;
  data: { [field: string]: EventValue };
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function controllerName(value: BrowserSessionController): 'agent' | 'user' | undefined {
  if (value === BrowserSessionController.AGENT) return 'agent';
  if (value === BrowserSessionController.USER) return 'user';
  return undefined;
}

const POINTER_KINDS: Partial<Record<BrowserSessionPointerKind, string>> = {
  [BrowserSessionPointerKind.MOVE]: 'move',
  [BrowserSessionPointerKind.CLICK]: 'click',
  [BrowserSessionPointerKind.DOWN]: 'down',
  [BrowserSessionPointerKind.UP]: 'up',
};

const AGENT_ACTION_KINDS: Partial<Record<BrowserSessionAgentActionKind, string>> = {
  [BrowserSessionAgentActionKind.CLICK]: 'click',
  [BrowserSessionAgentActionKind.DOUBLE_CLICK]: 'double_click',
  [BrowserSessionAgentActionKind.HOVER]: 'hover',
  [BrowserSessionAgentActionKind.TYPE]: 'type',
  [BrowserSessionAgentActionKind.FILL]: 'fill',
  [BrowserSessionAgentActionKind.SELECT]: 'select',
  [BrowserSessionAgentActionKind.PRESS]: 'press',
  [BrowserSessionAgentActionKind.SCROLL]: 'scroll',
  [BrowserSessionAgentActionKind.DRAG]: 'drag',
  [BrowserSessionAgentActionKind.UPLOAD]: 'upload',
  [BrowserSessionAgentActionKind.SCREENSHOT]: 'screenshot',
};

type PayloadCase = NonNullable<BrowserSessionMessage['payload']['case']>;
type PayloadValue<C extends PayloadCase> = Extract<
  BrowserSessionMessage['payload'],
  { case: C }
>['value'];

function readyEvent(sessionId: string, ready: PayloadValue<'ready'>): BrowserSessionRealtimeEvent {
  const controller = controllerName(ready.controller);
  return {
    type: 'browser-session:ready',
    data: {
      sessionId,
      url: ready.targetUrl,
      viewport: ready.viewport
        ? { width: ready.viewport.width, height: ready.viewport.height }
        : undefined,
      controller: controller || undefined,
      audioMuted: ready.audioMuted,
      host: ready.host,
      desktopInstanceId: ready.desktopInstanceId,
      targetId: ready.targetId,
    },
  };
}

function controllerEvent(
  sessionId: string,
  value: PayloadValue<'controller'>,
): BrowserSessionRealtimeEvent | null {
  const controller = controllerName(value.controller);
  if (!controller) return null;
  const { takeoverRequest } = value;
  if (!takeoverRequest) {
    return { type: 'browser-session:controller', data: { sessionId, controller } };
  }
  return { type: 'browser-session:controller', data: { sessionId, controller, takeoverRequest } };
}

function dialogEvent(
  sessionId: string,
  value: PayloadValue<'dialog'>,
): BrowserSessionRealtimeEvent {
  const dialog = value.dialog;
  return {
    type: 'browser-session:dialog',
    data: {
      sessionId,
      dialog: dialog
        ? {
            type: dialog.type,
            message: dialog.message,
            defaultValue: dialog.defaultValue !== undefined ? dialog.defaultValue : undefined,
          }
        : null,
    },
  };
}

function pointerEvent(
  sessionId: string,
  value: PayloadValue<'pointer'>,
): BrowserSessionRealtimeEvent | null {
  const kind = POINTER_KINDS[value.kind];
  return kind
    ? { type: 'browser-session:pointer', data: { sessionId, x: value.x, y: value.y, kind } }
    : null;
}

function agentActionEvent(
  sessionId: string,
  value: PayloadValue<'agentAction'>,
): BrowserSessionRealtimeEvent | null {
  const kind = AGENT_ACTION_KINDS[value.kind];
  if (!kind) return null;
  // Optional proto fields arrive as `undefined` when unset: keep them out.
  const fields = {
    x: value.x,
    y: value.y,
    toX: value.toX,
    toY: value.toY,
    deltaX: value.deltaX,
    deltaY: value.deltaY,
    detail: value.detail,
  };
  const defined = Object.fromEntries(
    Object.entries(fields).filter(([, field]) => field !== undefined),
  );
  return { type: 'browser-session:agent-action', data: { sessionId, kind, ...defined } };
}

function resultEvent(
  sessionId: string,
  value: PayloadValue<'result'>,
  requestId: string | undefined,
): BrowserSessionRealtimeEvent {
  const result = value.value ?? {};
  return {
    type: 'browser-session:result',
    data: {
      sessionId,
      requestId,
      ok: result.ok === true,
      value: result.value,
      error: isString(result.error) ? result.error : undefined,
    },
  };
}

function consoleEvent(
  sessionId: string,
  value: PayloadValue<'console'>,
): BrowserSessionRealtimeEvent {
  return {
    type: 'browser-session:console',
    data: {
      sessionId,
      level: value.level,
      text: value.text,
      url: value.url,
      line: value.line,
      column: value.column,
      timestamp: Number(value.occurredAtMs),
    },
  };
}

/**
 * Translate a `browser.v1` browser-session message into the panel's
 * `browser-session:*` event. Frames are not handled here: their bytes are
 * fetched from an authorized resource first. Returns null for payloads the
 * panel does not consume (client → server requests, unknown cases).
 */
export function browserSessionEventFromV1(
  browser: BrowserSessionMessage,
  requestId?: string,
): BrowserSessionRealtimeEvent | null {
  const sessionId = browser.browserSessionId;
  const payload = browser.payload;
  switch (payload.case) {
    case 'ready':
      return readyEvent(sessionId, payload.value);
    case 'viewport':
      return {
        type: 'browser-session:viewport',
        data: { sessionId, width: payload.value.width, height: payload.value.height },
      };
    case 'navigated':
      return { type: 'browser-session:navigated', data: { sessionId, url: payload.value.url } };
    case 'controller':
      return controllerEvent(sessionId, payload.value);
    case 'dialog':
      return dialogEvent(sessionId, payload.value);
    case 'agentOpened':
      return {
        type: 'browser-session:agent-opened',
        data: {
          sessionId,
          threadId: payload.value.threadId,
          url: payload.value.url,
          host: payload.value.host,
          desktopInstanceId: payload.value.desktopInstanceId,
          targetId: payload.value.targetId,
        },
      };
    case 'audio':
      return { type: 'browser-session:audio', data: { sessionId, muted: payload.value.muted } };
    case 'download':
      return downloadEvent(sessionId, payload.value);
    case 'pointer':
      return pointerEvent(sessionId, payload.value);
    case 'agentAction':
      return agentActionEvent(sessionId, payload.value);
    case 'result':
      return resultEvent(sessionId, payload.value, requestId);
    case 'status':
      return { type: 'browser-session:error', data: { sessionId, message: payload.value.message } };
    case 'close':
      return {
        type: 'browser-session:closed',
        data: {
          sessionId,
          reason: payload.value.reason,
          closeId: payload.value.closeId || undefined,
          message: payload.value.message || undefined,
        },
      };
    case 'console':
      return consoleEvent(sessionId, payload.value);
    default:
      return null;
  }
}

const DOWNLOAD_OUTCOMES = new Set(['in-progress', 'completed', 'canceled', 'failed']);

/** A runner download update (openspec `browser-downloads`); an unknown outcome reads as failed. */
function downloadEvent(
  sessionId: string,
  value: {
    id: string;
    name: string;
    bytes: bigint;
    outcome: string;
    reason?: string;
    startedAtMs: bigint;
    endedAtMs?: bigint;
  },
): BrowserSessionRealtimeEvent {
  return {
    type: 'browser-session:download',
    data: {
      sessionId,
      id: value.id,
      name: value.name,
      bytes: Number(value.bytes),
      outcome: DOWNLOAD_OUTCOMES.has(value.outcome) ? value.outcome : 'failed',
      reason: value.reason || undefined,
      startedAt: Number(value.startedAtMs),
      endedAt: value.endedAtMs === undefined ? undefined : Number(value.endedAtMs),
    },
  };
}
