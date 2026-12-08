/**
 * Bytes one WebSocket may have queued before Bun closes it. bun-engine ignores
 * `send`'s result, so without a close a browser that stops reading keeps Bun's
 * default 16 MiB queued and later events are silently dropped; closed, the
 * browser reconnects and resyncs. Above the runner carrier's own 16 MiB cap
 * (websocket-carrier.ts), which closes a slow carrier socket first, with its
 * own reason.
 */
export const WEBSOCKET_BACKPRESSURE_LIMIT = 32 * 1024 * 1024;

/**
 * Bun's limits for the whole server, set apart from Socket.IO's own buffer
 * (`SOCKETIO_MAX_MESSAGE_BYTES`), which bun-engine would otherwise reuse for
 * both. HTTP bodies: uploads are relayed to the runner, whose tunnel accepts up
 * to `RUNNER_GRPC_MAX_MESSAGE_BYTES`. WebSocket messages: the runner carrier
 * sends whatever it read from its local gRPC socket as one message, so its
 * messages are not bounded by the negotiated frame size.
 */
export const HTTP_MAX_REQUEST_BODY_BYTES = 32 * 1024 * 1024;
export const WEBSOCKET_MAX_PAYLOAD_BYTES = 32 * 1024 * 1024;

/** WebSocket close code for a message larger than the receiver accepts (RFC 6455). */
const MESSAGE_TOO_BIG = 1009;

interface SizedMessageHandlers {
  message(ws: { close(code?: number, reason?: string): void }, message: any): void;
}

/**
 * `handlers` whose `message` closes the socket instead of handling a message
 * over `maxBytes`. For the Socket.IO sockets, which share Bun's WebSocket
 * payload limit with the runner carrier: Bun's limit has to fit the carrier,
 * so Socket.IO's smaller one is enforced here.
 */
export function withMessageSizeCap<H extends SizedMessageHandlers>(
  handlers: H,
  maxBytes: number,
): H {
  return {
    ...handlers,
    message: (ws, message) => {
      // Bun gives a text message as a string, a binary one as a Buffer.
      if (Buffer.byteLength(message) > maxBytes) {
        ws.close(MESSAGE_TOO_BIG, 'message too big');
        return;
      }
      handlers.message(ws, message);
    },
  };
}

/** `handlers` with the server's backpressure limit, closing a socket that reaches it. */
export function withBackpressureClose<H extends object>(
  handlers: H,
): H & { backpressureLimit: number; closeOnBackpressureLimit: true } {
  return {
    ...handlers,
    backpressureLimit: WEBSOCKET_BACKPRESSURE_LIMIT,
    closeOnBackpressureLimit: true,
  };
}

/**
 * Bun server options from bun-engine's `handler()` with the server's own
 * limits. bun-engine sets Bun's HTTP body and WebSocket payload limits to
 * Socket.IO's buffer; uploads and the runner carrier need more, so Bun gets
 * its own and Socket.IO's is enforced per message on its sockets only.
 * `route` sends each WebSocket event to Socket.IO or the runner carrier.
 */
export function withServerLimits<O extends { websocket: SizedMessageHandlers }>(
  engineHandler: O,
  socketIoMaxMessageBytes: number,
  route: (socketIo: O['websocket']) => O['websocket'],
) {
  return {
    ...engineHandler,
    maxRequestBodySize: HTTP_MAX_REQUEST_BODY_BYTES,
    websocket: withBackpressureClose({
      ...route(withMessageSizeCap(engineHandler.websocket, socketIoMaxMessageBytes)),
      maxPayloadLength: WEBSOCKET_MAX_PAYLOAD_BYTES,
    }),
  };
}
