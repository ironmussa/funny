import { afterEach, describe, expect, spyOn, test } from 'bun:test';

import { io as createClient } from 'socket.io-client';
import { z } from 'zod';

import { resolveCorsOrigins } from '../../lib/cors-origins.js';
import {
  closeSocketIO,
  createSocketIOServer,
  getEngine,
  getIO,
  SOCKETIO_HANDSHAKES_PER_MINUTE,
} from '../../services/socketio.js';
import { setupBrowserNamespace } from '../../services/socketio/browser-namespace.js';
import { allowedOrigins, authInstance } from '../../services/socketio/state.js';

const realSetInterval = globalThis.setInterval;
const realClearInterval = globalThis.clearInterval;

describe('socketio bootstrap', () => {
  afterEach(async () => {
    await closeSocketIO();
  });

  test('createSocketIOServer wires engine, auth, and the browser event sink', () => {
    const auth = { api: { getSession: async () => null } };

    const { io, engine, browserEvents } = createSocketIOServer(auth, ['http://localhost:5173']);

    expect(io).toBeDefined();
    expect(engine).toBeDefined();
    expect(getIO()).toBe(io);
    expect(getEngine()).toBe(engine);
    expect(authInstance).toBe(auth);
    expect(allowedOrigins).toEqual(['http://localhost:5173']);
    expect(browserEvents.stats()).toEqual({ browserClients: 0, browserUsers: 0 });
  });

  test('closeSocketIO clears server state', async () => {
    createSocketIOServer({ api: {} }, ['http://localhost:5173']);
    await closeSocketIO();
    expect(() => getIO()).toThrow(/not initialized/);
  });

  test('a browser that joins after closeSocketIO is told the server is shutting down', async () => {
    const origin = 'http://localhost:5173';
    const getSession = async () => ({ user: { id: 'user-1' } });
    const { engine } = createSocketIOServer({ api: { getSession } }, [origin]);
    setupBrowserNamespace({
      getRunnerUserId: async () => null,
      getProjectOwnerId: async () => null,
    });
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, ...engine.handler() });
    const join = () => {
      const client = createClient(`http://127.0.0.1:${server.port}`, {
        transports: ['websocket'],
        forceNew: true,
        reconnection: false,
        extraHeaders: { Origin: origin, Cookie: 'funny.session=valid' },
      });
      return new Promise<string>((resolve) => {
        client.once('connect', () => resolve('connected'));
        client.once('connect_error', (error) => resolve(error.message));
      }).finally(() => client.disconnect());
    };
    try {
      expect(await join()).toBe('connected');
      // The host still listens until the runner transport has closed.
      await closeSocketIO();
      expect(await join()).toBe('Server shutting down');
    } finally {
      server.stop(true);
    }
  });

  test('Socket.IO polling handshake allows the built local app origin', async () => {
    const auth = { api: { getSession: async () => null } };
    const corsOrigins = resolveCorsOrigins({
      PORT: '3001',
      VITE_PORT: '5173',
      CORS_ORIGIN: 'http://localhost:5173,http://127.0.0.1:5173',
    });
    const { engine } = createSocketIOServer(auth, corsOrigins);

    // SAFETY: a polling handshake only asks the Bun server for the peer's address.
    const res = await engine.handleRequest(
      new Request('http://127.0.0.1:3001/socket.io/?EIO=4&transport=polling', {
        headers: { origin: 'http://localhost:3001' },
      }),
      { requestIP: () => null } as any,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('http://localhost:3001');
    expect(res.headers.get('access-control-allow-credentials')).toBe('true');
  });

  test('one address opens a bounded number of sessions a minute, and keeps those it has', async () => {
    const { engine } = createSocketIOServer({ api: {} }, []);
    const request = (address: string, sid = '') =>
      engine.handleRequest(
        new Request(`http://127.0.0.1/socket.io/?EIO=4&transport=polling${sid && `&sid=${sid}`}`),
        // SAFETY: see the handshake above.
        { requestIP: () => ({ address }) } as any,
      );

    const opened = await (await request('192.0.2.1')).text();
    for (let n = 1; n < SOCKETIO_HANDSHAKES_PER_MINUTE; n += 1) await request('192.0.2.1');
    expect((await request('192.0.2.1')).status).toBe(403);
    expect((await request('192.0.2.2')).status).toBe(200);

    const { sid } = z.object({ sid: z.string() }).parse(JSON.parse(opened.slice(1)));
    engine.close();
    expect((await request('192.0.2.1', sid)).status).not.toBe(403);
  });

  test('several upgrade probes leave no timer behind once the socket closes', async () => {
    const { engine } = createSocketIOServer({ api: {} }, []);
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, ...engine.handler() });
    // The engine keeps a polling session's request open with a 100 ms interval per probe.
    const live = new Set<unknown>();
    const starts = spyOn(globalThis, 'setInterval').mockImplementation(((
      run: () => void,
      ms: number,
    ) => {
      const timer = realSetInterval(run, ms);
      if (ms === 100) live.add(timer);
      return timer;
    }) as typeof setInterval);
    const ends = spyOn(globalThis, 'clearInterval').mockImplementation(((timer: Timer) => {
      live.delete(timer);
      realClearInterval(timer);
    }) as typeof clearInterval);
    try {
      const at = `127.0.0.1:${server.port}/socket.io/?EIO=4`;
      const opened = await (await fetch(`http://${at}&transport=polling`)).text();
      const { sid } = z.object({ sid: z.string() }).parse(JSON.parse(opened.slice(1)));
      const ws = new WebSocket(`ws://${at}&transport=websocket&sid=${sid}`);
      await new Promise((resolve) => (ws.onopen = resolve));
      const answered = new Promise((resolve) => (ws.onmessage = resolve));
      ws.send('2probe');
      await answered;
      expect(live.size).toBe(1);
      const closed = new Promise((resolve) => (ws.onclose = resolve));
      for (let n = 0; n < 5; n += 1) ws.send('2probe');
      await closed; // the server ends a transport that probes twice
      await Bun.sleep(20);
      expect(live.size).toBe(0);
    } finally {
      starts.mockRestore();
      ends.mockRestore();
      for (const timer of live) realClearInterval(timer as Timer);
      server.stop(true);
    }
  });
});
