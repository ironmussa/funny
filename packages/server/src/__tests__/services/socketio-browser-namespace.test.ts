import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';

import { Server as BunEngine } from '@socket.io/bun-engine';

import { log } from '../../lib/logger.js';
import { RunnerGrpcSessionRegistry } from '../../services/grpc/session-registry.js';
import { setupBrowserNamespace } from '../../services/socketio/browser-namespace.js';
import { bindSocketIOServer, closeSocketIOServer } from '../../services/socketio/state.js';
import { createMockIo, createMockSocket } from '../helpers/socketio-test-mocks.js';

describe('setupBrowserNamespace', () => {
  let presence: RunnerGrpcSessionRegistry;

  beforeEach(() => {
    presence = new RunnerGrpcSessionRegistry({ heartbeatTimeoutMs: 10_000 });
  });

  const dependencies = () => ({
    presence,
    getRunnerUserId: async () => null,
    getProjectOwnerId: async () => null,
  });
  afterEach(async () => {
    await closeSocketIOServer();
  });

  /** The namespace's check, on a server that answers sessions with `getSession`. */
  function openNamespace(getSession: () => Promise<unknown>) {
    const { io } = createMockIo();
    type Admission = (socket: any, next: (err?: Error) => void) => Promise<void>;
    const checks: Admission[] = [];
    const namespace = { use: (check: Admission) => checks.push(check), on: () => {} };
    bindSocketIOServer(
      Object.assign(io, { close: () => {}, of: () => namespace }),
      new BunEngine(),
      { api: { getSession } },
      ['http://localhost:5173'],
    );
    setupBrowserNamespace(dependencies());
    /** The refusal's reason, or `admitted`. */
    return async (headers: Record<string, string | undefined>) => {
      let outcome = 'unanswered';
      await checks[0]!({ handshake: { headers } }, (error) => {
        outcome = error ? error.message : 'admitted';
      });
      return outcome;
    };
  }

  test('rejects upgrades when Origin is not allowlisted', async () => {
    const authMiddlewares: Array<(socket: any, next: (err?: Error) => void) => void> = [];
    const { io } = createMockIo();
    const ioWithClose = Object.assign(io, {
      close: () => {},
      of: () => ({
        use(fn: (socket: any, next: (err?: Error) => void) => void) {
          authMiddlewares.push(fn);
        },
        on: () => {},
      }),
    });

    bindSocketIOServer(ioWithClose, new BunEngine(), { api: {} }, ['http://localhost:5173']);
    setupBrowserNamespace(dependencies());

    let rejected: Error | undefined;
    await authMiddlewares[0]?.(
      { handshake: { headers: { origin: 'https://evil.test' } } },
      (err) => {
        rejected = err;
      },
    );

    expect(rejected?.message).toBe('Origin not allowed');
  });

  test('rejects missing and invalid sessions without activating the namespace', async () => {
    const authMiddlewares: Array<(socket: any, next: (err?: Error) => void) => void> = [];
    const { io } = createMockIo();
    const ioWithClose = Object.assign(io, {
      close: () => {},
      of: () => ({
        use(fn: (socket: any, next: (err?: Error) => void) => void) {
          authMiddlewares.push(fn);
        },
        on: () => {},
      }),
    });
    bindSocketIOServer(ioWithClose, new BunEngine(), { api: { getSession: async () => null } }, [
      'http://localhost:5173',
    ]);
    setupBrowserNamespace(dependencies());

    const authenticate = authMiddlewares[0]!;
    let missingCookie: Error | undefined;
    await authenticate({ handshake: { headers: { origin: 'http://localhost:5173' } } }, (error) => {
      missingCookie = error;
    });
    let invalidSession: Error | undefined;
    await authenticate(
      {
        handshake: {
          headers: { origin: 'http://localhost:5173', cookie: 'funny.session=expired' },
        },
      },
      (error) => {
        invalidSession = error;
      },
    );

    expect(missingCookie?.message).toBe('No session cookie');
    expect(invalidSession?.message).toBe('Invalid session');
  });

  describe('while the server shuts down', () => {
    const allowed = { origin: 'http://localhost:5173', cookie: 'funny.session=valid' };

    test('refuses an allowed origin with a temporary reason', async () => {
      const join = openNamespace(async () => ({ user: { id: 'user-1' } }));
      expect(await join(allowed)).toBe('admitted');

      await closeSocketIOServer();

      expect(await join(allowed)).toBe('Server shutting down');
      expect(await join({ origin: allowed.origin })).toBe('Server shutting down');
    });

    test.each([
      ['a valid session', async () => ({ user: { id: 'user-1' } })],
      ['no session', async () => null],
      ['an error', () => Promise.reject(new Error('database closed'))],
    ])('refuses a check under way that ends with %s', async (_name, answer) => {
      const lookup = Promise.withResolvers<void>();
      const join = openNamespace(() => lookup.promise.then(answer));
      const outcome = join(allowed);

      await closeSocketIOServer();
      lookup.resolve();

      expect(await outcome).toBe('Server shutting down');
    });
  });

  test('refuses a missing origin and logs each refused origin', async () => {
    const warn = spyOn(log, 'warn');
    try {
      const join = openNamespace(async () => null);
      for (const origin of [undefined, 'https://evil.test']) {
        expect(await join({ origin })).toBe('Origin not allowed');
        expect(warn).toHaveBeenLastCalledWith(
          expect.stringContaining('Origin not in allowlist'),
          expect.objectContaining({ origin: origin ?? null }),
        );
      }
    } finally {
      warn.mockRestore();
    }
  });

  test('emits runner:status to newly connected browser sockets', async () => {
    const connectionHandlers: Array<(socket: any) => void> = [];
    const { io } = createMockIo();
    const ioWithClose = Object.assign(io, {
      close: () => {},
      of: () => ({
        use: (_fn: unknown) => {},
        on(event: string, fn: (socket: any) => void) {
          if (event === 'connection') connectionHandlers.push(fn);
        },
      }),
    });

    bindSocketIOServer(ioWithClose, new BunEngine(), { api: {} }, ['http://localhost:5173']);
    setupBrowserNamespace(dependencies());

    // SAFETY: the namespace reads only conn.transport.name; the rest of engine.io's Transport is unused.
    const socket = createMockSocket({
      data: { userId: 'user-1' },
      conn: { transport: { name: 'websocket' } },
      join: mock(() => {}),
    } as any);

    connectionHandlers[0]?.(socket);

    // The connection handler emits readiness asynchronously.
    await new Promise((r) => setTimeout(r, 0));

    // The value, not just the event: a presence answer that is a Promise must
    // be awaited, or it reads as truthy and every browser sees "online".
    expect(socket.emitted.find((e) => e.event === 'runner:status')?.data).toEqual({
      status: 'offline',
    });
    expect(await presence.userHasAvailableRunner('user-1')).toBe(false);

    presence.activate('runner-1', { invalidate: () => {} }, 'user-1');
    // SAFETY: the namespace reads only conn.transport.name; the rest of engine.io's Transport is unused.
    const second = createMockSocket({
      data: { userId: 'user-1' },
      conn: { transport: { name: 'websocket' } },
      join: mock(() => {}),
    } as any);
    connectionHandlers[0]?.(second);
    await new Promise((r) => setTimeout(r, 0));
    expect(second.emitted.find((e) => e.event === 'runner:status')?.data).toEqual({
      status: 'online',
    });
    presence.closeAll();
  });
});
