import {
  parseSocketPayload,
  socketObjectPayloadSchema,
  type SocketObjectPayload,
  type SocketIoArgument,
} from '@funny/shared/socket-events';
import type { Socket } from 'socket.io';
import type { z, ZodTypeAny } from 'zod';

import { log } from '../../lib/logger.js';
import { isPlainObject, isString } from '../../lib/value-guards.js';

/** Whether the client passed an acknowledgement callback (Socket.IO passes data arguments too). */
function isAckCallback<T>(
  value: ((response: T) => void) | undefined,
): value is (response: T) => void {
  return typeof value === 'function';
}

export interface SocketHandlerContext {
  socket: Socket;
  eventName: string;
}

/**
 * Return false to drop the event (after optional side effects in the middleware).
 * A middleware sees only the event's context: the payload is parsed after it, by
 * the event's schema.
 */
export type SocketEventMiddleware = (ctx: SocketHandlerContext) => boolean | Promise<boolean>;

export function registerSocketHandlers(
  socket: Socket,
  spec: {
    events: readonly string[];
    middleware?: SocketEventMiddleware[];
    handler: (ctx: SocketHandlerContext, payload: SocketObjectPayload) => void | Promise<void>;
  },
): void {
  registerSocketHandlersWithSchema(socket, {
    ...spec,
    payloadSchema: socketObjectPayloadSchema,
  });
}

export function registerSocketHandlersWithSchema<TSchema extends ZodTypeAny>(
  socket: Socket,
  spec: {
    events: readonly string[];
    payloadSchema: TSchema;
    middleware?: SocketEventMiddleware[];
    handler: (ctx: SocketHandlerContext, payload: z.infer<TSchema>) => void | Promise<void>;
  },
): void {
  const middleware = spec.middleware ?? [];
  for (const eventName of spec.events) {
    socket.on(eventName, async (data: SocketIoArgument) => {
      const ctx: SocketHandlerContext = { socket, eventName };
      // Socket.IO ignores the listener's promise, so a rejection that leaves it
      // is an unhandled one that no longer says which event it came from.
      try {
        for (const mw of middleware) {
          if (!(await mw(ctx))) return;
        }
        const payload = parseSocketPayload(spec.payloadSchema, data);
        if (payload === null) return;
        await spec.handler(ctx, payload);
      } catch (error) {
        log.error('Socket event handler failed', {
          namespace: 'socketio',
          event: eventName,
          error: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        });
      }
    });
  }
}

export function registerSocketRpc<
  TResponse,
  TSchema extends ZodTypeAny = typeof socketObjectPayloadSchema,
>(
  socket: Socket,
  eventName: string,
  spec: {
    payloadSchema?: TSchema;
    invalidPayloadResponse?: TResponse;
    middleware?: SocketEventMiddleware[];
    handler: (
      ctx: SocketHandlerContext,
      ack: (response: TResponse) => void,
      data: z.infer<TSchema>,
    ) => void | Promise<void>;
  },
): void {
  socket.on(eventName, async (data: SocketIoArgument, ack?: (response: TResponse) => void) => {
    try {
      // SAFETY: payloadSchema is omitted only by callers on the default TSchema
      // (typeof socketObjectPayloadSchema); every explicit TSchema caller passes its schema.
      const schema = (spec.payloadSchema ?? socketObjectPayloadSchema) as TSchema;
      const payload = parseSocketPayload(schema, data);
      const requestId =
        isPlainObject(data) && '_requestId' in data && isString(data._requestId)
          ? data._requestId
          : null;
      const respond = isAckCallback(ack)
        ? ack
        : requestId
          ? (response: TResponse) => {
              socket.emit('data:response', { requestId, response });
            }
          : null;
      if (!respond) return;
      const ctx: SocketHandlerContext = { socket, eventName };
      for (const mw of spec.middleware ?? []) {
        if (!(await mw(ctx))) return;
      }
      if (payload === null) {
        if (spec.invalidPayloadResponse !== undefined) respond(spec.invalidPayloadResponse);
        return;
      }
      await spec.handler(ctx, respond, payload);
    } catch (error) {
      log.error('Unhandled socket RPC handler error', {
        namespace: 'socketio',
        eventName,
        socketId: socket.id,
        err: error,
      });
    }
  });
}
