/**
 * Socket.IO server setup for browser communication.
 *
 * Uses @socket.io/bun-engine for native Bun WebSocket integration
 * instead of the default engine.io (which requires Node.js HTTP server events).
 *
 * Handler wiring lives under ./socketio/ — this file is bootstrap only.
 */

import { Server as BunEngine } from '@socket.io/bun-engine';
import { Server as SocketIOServer } from 'socket.io';

import { callerAddress } from '../lib/client-ip.js';
import { log } from '../lib/logger.js';
import { createSlidingWindowLimiter } from '../middleware/rate-limit.js';
import { setBrowserEventSink } from './browser-events.js';
import { SocketIoBrowserEventSink } from './socketio/browser-event-sink.js';
import { isAllowedBrowserOrigin } from './socketio/origin.js';
import { bindSocketIOServer, closeSocketIOServer, getEngine, getIO } from './socketio/state.js';

export { isAllowedBrowserOrigin, getEngine, getIO };

/**
 * Create and configure the Socket.IO server with Bun engine.
 * Must be called after auth is initialized.
 */
/** The Socket.IO server, the Bun engine it is bound to, and its browser event sink. */
interface SocketIOHandles {
  io: SocketIOServer;
  engine: BunEngine;
  browserEvents: SocketIoBrowserEventSink;
}

/**
 * The largest message a browser may send over Socket.IO (a WebSocket message,
 * or a polling POST). The largest legitimate one is a browser.v1 carrier frame,
 * capped at `BROWSER_V1_DEFAULT_MAX_MESSAGE_BYTES` (2 MiB) and base64-grown
 * over polling; terminal input is cut at the runner frame size (64 KiB). The
 * Bun host keeps its own, larger, HTTP body and WebSocket payload limits for
 * uploads and the runner carrier (hosts/bun/websocket-limits.ts) and enforces
 * this one on the Socket.IO sockets.
 */
export const SOCKETIO_MAX_MESSAGE_BYTES = 4 * 1024 * 1024;

/**
 * New sessions one address may open per minute. The session is checked only
 * when the client joins the namespace, and Socket.IO drops one that never does
 * after 45 s, so this also bounds the sessions without a user an address can
 * hold. A browser opens one per tab, and one more per reconnection.
 */
export const SOCKETIO_HANDSHAKES_PER_MINUTE = 240;

export function createSocketIOServer(auth: any, corsOrigins: string[]): SocketIOHandles {
  const handshakes = createSlidingWindowLimiter({
    windowMs: 60_000,
    max: SOCKETIO_HANDSHAKES_PER_MINUTE,
  });
  const engine = new BunEngine({
    path: '/socket.io/',
    pingInterval: 25_000,
    pingTimeout: 20_000,
    maxHttpBufferSize: SOCKETIO_MAX_MESSAGE_BYTES,
    allowRequest: (req, server) => {
      // A request of an open session (polling, or its upgrade) is not a new one.
      if (new URL(req.url).searchParams.has('sid')) return Promise.resolve();
      const address = callerAddress(req.headers, server.requestIP(req)?.address);
      if (!address || !handshakes.hit(address)) return Promise.resolve();
      return Promise.reject('Too many connections');
    },
    cors: {
      origin: corsOrigins,
      credentials: true,
    },
  });

  const io = new SocketIOServer();
  io.bind(engine);

  bindSocketIOServer(io, engine, auth, corsOrigins);
  const browserEvents = new SocketIoBrowserEventSink(io);
  setBrowserEventSink(browserEvents);

  log.info('Socket.IO server created with Bun engine', { namespace: 'socketio' });

  return { io, engine, browserEvents };
}

export async function closeSocketIO(): Promise<void> {
  await closeSocketIOServer();
}
