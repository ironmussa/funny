import { describe, test, expect, spyOn } from 'bun:test';

import { log } from '../../lib/logger.js';
import {
  registerSocketHandlers,
  registerSocketRpc,
  type SocketEventMiddleware,
} from '../../services/socketio/router.js';
import { createMockSocket } from '../helpers/socketio-test-mocks.js';

describe('socketio router', () => {
  test('registerSocketHandlers skips invalid payloads', async () => {
    const socket = createMockSocket();
    let calls = 0;
    registerSocketHandlers(socket, {
      events: ['demo:event'],
      handler: async () => {
        calls++;
      },
    });

    await socket.trigger('demo:event', []);
    expect(calls).toBe(0);

    await socket.trigger('demo:event', { ok: true });
    expect(calls).toBe(1);
  });

  test('registerSocketHandlers runs middleware chain', async () => {
    const socket = createMockSocket();
    let calls = 0;
    const block: SocketEventMiddleware = () => false;
    registerSocketHandlers(socket, {
      events: ['demo:blocked'],
      middleware: [block],
      handler: async () => {
        calls++;
      },
    });

    await socket.trigger('demo:blocked', { ok: true });
    expect(calls).toBe(0);
  });

  test.each(['handler', 'middleware'])(
    'registerSocketHandlers logs a rejecting %s with its event and does not reject',
    async (source) => {
      const logged = spyOn(log, 'error').mockImplementation(() => log);
      try {
        const socket = createMockSocket();
        const fail = async () => {
          throw new Error('boom');
        };
        registerSocketHandlers(socket, {
          events: ['demo:failing'],
          middleware: source === 'middleware' ? [fail] : [],
          handler: source === 'handler' ? fail : () => {},
        });

        await expect(
          socket.trigger('demo:failing', { secret: 'typed text' }),
        ).resolves.toBeUndefined();

        expect(logged).toHaveBeenCalledTimes(1);
        const entry: unknown[] = logged.mock.calls[0] ?? [];
        expect(entry[1]).toMatchObject({ event: 'demo:failing', error: 'boom' });
        expect(JSON.stringify(logged.mock.calls)).not.toContain('typed text');
      } finally {
        logged.mockRestore();
      }
    },
  );

  test('registerSocketRpc requires an ack callback', async () => {
    const socket = createMockSocket();
    let ackCalls = 0;
    registerSocketRpc(socket, 'demo:rpc', {
      handler: async (_ctx, ack) => {
        ack({ ok: true });
      },
    });

    await socket.trigger('demo:rpc', {});
    expect(ackCalls).toBe(0);

    await socket.triggerRpc('demo:rpc', {}, () => {
      ackCalls++;
    });
    expect(ackCalls).toBe(1);
  });

  test('registerSocketRpc skips invalid payloads', async () => {
    const socket = createMockSocket();
    let calls = 0;
    registerSocketRpc(socket, 'demo:rpc', {
      handler: async (_ctx, ack, data) => {
        calls++;
        ack({ payload: data });
      },
    });

    await socket.triggerRpc('demo:rpc', [], () => {
      calls++;
    });
    expect(calls).toBe(0);

    await socket.triggerRpc('demo:rpc', { ok: true }, () => {
      calls++;
    });
    expect(calls).toBe(2);
  });

  test('catches and suppresses rejections thrown by event and RPC handlers', async () => {
    const socket = createMockSocket();
    registerSocketHandlers(socket, {
      events: ['demo:fail'],
      handler: async () => {
        throw new Error('event boom');
      },
    });
    registerSocketRpc(socket, 'demo:rpc-fail', {
      handler: async () => {
        throw new Error('rpc boom');
      },
    });

    await expect(socket.trigger('demo:fail', { ok: true })).resolves.toBeUndefined();
    await expect(
      socket.triggerRpc('demo:rpc-fail', { ok: true }, () => {}),
    ).resolves.toBeUndefined();
  });
});
