import { describe, expect, test } from 'bun:test';

import { BROWSER_V1_DEFAULT_MAX_MESSAGE_BYTES } from '@funny/shared/browser-protocol';
import { RUNNER_GRPC_MAX_MESSAGE_BYTES } from '@funny/shared/runner-protocol';

import {
  HTTP_MAX_REQUEST_BODY_BYTES,
  WEBSOCKET_BACKPRESSURE_LIMIT,
  WEBSOCKET_MAX_PAYLOAD_BYTES,
  withBackpressureClose,
  withMessageSizeCap,
  withServerLimits,
} from '../../hosts/bun/websocket-limits.js';
import { SOCKETIO_MAX_MESSAGE_BYTES } from '../../services/socketio.js';

function fakeSocket() {
  const closes: Array<[number | undefined, string | undefined]> = [];
  return { closes, close: (code?: number, reason?: string) => void closes.push([code, reason]) };
}

describe('Socket.IO message cap', () => {
  test('passes a message at the cap and closes the socket on a larger one', () => {
    const received: unknown[] = [];
    const handlers = withMessageSizeCap(
      { message: (_ws: unknown, message: unknown) => void received.push(message) },
      8,
    );
    const ws = fakeSocket();

    handlers.message(ws, new Uint8Array(8));
    handlers.message(ws, 'é'.repeat(4)); // 8 UTF-8 bytes
    expect(received).toHaveLength(2);
    expect(ws.closes).toEqual([]);

    handlers.message(ws, new Uint8Array(9));
    handlers.message(ws, 'é'.repeat(5)); // 5 characters, 10 bytes
    expect(received).toHaveLength(2);
    expect(ws.closes).toEqual([
      [1009, 'message too big'],
      [1009, 'message too big'],
    ]);
  });

  test('server limits: Bun keeps the large body and payload limits, Socket.IO alone gets its cap', () => {
    const toEngine: number[] = [];
    const toCarrier: number[] = [];
    // What bun-engine's handler() returns: its buffer as Bun's limits.
    const engineHandler = {
      idleTimeout: 50,
      maxRequestBodySize: 4,
      websocket: {
        maxPayloadLength: 4,
        message: (_ws: unknown, message: Uint8Array) => void toEngine.push(message.byteLength),
      },
    };
    const options = withServerLimits(engineHandler, 4, (socketIo) => ({
      ...socketIo,
      message: (ws: any, message: Uint8Array) =>
        void (ws.carrier ? toCarrier.push(message.byteLength) : socketIo.message(ws, message)),
    }));

    expect(options).toMatchObject({
      idleTimeout: 50,
      maxRequestBodySize: HTTP_MAX_REQUEST_BODY_BYTES,
      websocket: {
        maxPayloadLength: WEBSOCKET_MAX_PAYLOAD_BYTES,
        backpressureLimit: WEBSOCKET_BACKPRESSURE_LIMIT,
        closeOnBackpressureLimit: true,
      },
    });
    const browser = fakeSocket();
    options.websocket.message(browser, new Uint8Array(5));
    options.websocket.message({ ...fakeSocket(), carrier: true }, new Uint8Array(1024));
    expect(browser.closes).toEqual([[1009, 'message too big']]);
    expect(toEngine).toEqual([]);
    expect(toCarrier).toEqual([1024]);
  });

  test('fits the largest browser message, and stays below what Bun accepts for the carrier and uploads', () => {
    // A browser.v1 frame, base64-encoded when the browser falls back to polling.
    expect(SOCKETIO_MAX_MESSAGE_BYTES).toBeGreaterThan(
      Math.ceil(BROWSER_V1_DEFAULT_MAX_MESSAGE_BYTES / 3) * 4,
    );
    expect(SOCKETIO_MAX_MESSAGE_BYTES).toBeLessThan(WEBSOCKET_MAX_PAYLOAD_BYTES);
    // Uploads are relayed to the runner's tunnel, which accepts a gRPC message's worth.
    expect(HTTP_MAX_REQUEST_BODY_BYTES).toBeGreaterThanOrEqual(RUNNER_GRPC_MAX_MESSAGE_BYTES);
  });
});

describe('Bun WebSocket backpressure', () => {
  test('closes a socket that reaches the limit, above the runner carrier cap', () => {
    const open = () => undefined;
    const handlers = withBackpressureClose({ open, maxPayloadLength: 1 });

    expect(handlers).toMatchObject({
      open,
      maxPayloadLength: 1,
      backpressureLimit: WEBSOCKET_BACKPRESSURE_LIMIT,
      closeOnBackpressureLimit: true,
    });
    // The carrier closes a slow socket itself at 16 MiB (websocket-carrier.ts).
    expect(WEBSOCKET_BACKPRESSURE_LIMIT).toBeGreaterThan(16 * 1024 * 1024);
  });
});
