import { ORIGIN_NOT_ALLOWED, SERVER_SHUTTING_DOWN } from '@funny/shared/socket-events';
import type { Socket } from 'socket.io';

import { log } from '../../lib/logger.js';
import type { RunnerAccess } from '../runner-access/index.js';
import type { RunnerPresencePort, RunnerRequestPort, RunnerTerminalPort } from '../runner-ports.js';
import { clearSocketRate } from '../socketio-rate-limit.js';
import { setupBrowserPtyListRpc } from './browser-pty-list.js';
import { setupBrowserPtyHandlers } from './browser-pty.js';
import type { BrowserPtyDependencies } from './browser-pty.js';
import { setupBrowserSessionHandlers } from './browser-session.js';
import { setupBrowserV1Events } from './browser-v1-events.js';
import { setupBrowserV1Interactive } from './browser-v1-interactive.js';
import { setupBrowserV1Negotiation } from './browser-v1-negotiation.js';
import { setupBrowserV1Operations } from './browser-v1-operations.js';
import {
  BrowserV1RolloutPolicy,
  browserV1RolloutPolicyFromEnvironment,
} from './browser-v1-rollout.js';
import { setupBrowserV1SessionGuard } from './browser-v1-session-guard.js';
import { isAllowedBrowserOrigin } from './origin.js';
import { allowedOrigins, authInstance, getIO, isSocketIOServerClosed } from './state.js';
import { setupThreadPresenceHandlers } from './thread-presence.js';

export interface BrowserNamespaceDependencies extends Omit<BrowserPtyDependencies, 'terminals'> {
  presence?: RunnerPresencePort;
  requests?: RunnerRequestPort;
  terminals?: RunnerTerminalPort;
  /** Runner selection + certification (runner-request-isolation). Production: `runnerAccess`. */
  runnerAccess?: RunnerAccess;
  /** Ownership of runner resources named in browser.v1 operation requests. */
  getRunnerUserId(runnerId: string): Promise<string | null>;
  browserV1Rollout?: BrowserV1RolloutPolicy;
}

export function setupBrowserNamespace(dependencies: BrowserNamespaceDependencies): void {
  const io = getIO();
  const browserNsp = io.of('/');
  const browserV1Rollout = dependencies.browserV1Rollout ?? browserV1RolloutPolicyFromEnvironment();

  browserNsp.use(async (socket, next) => {
    const refuse = (reason: string) =>
      next(new Error(isSocketIOServerClosed() ? SERVER_SHUTTING_DOWN : reason));

    // Closing clears the allowed origins and the auth instance: nothing below
    // can judge a browser any more, so none is admitted.
    if (isSocketIOServerClosed()) return refuse(SERVER_SHUTTING_DOWN);

    try {
      const origin = socket.handshake.headers.origin;
      if (!isAllowedBrowserOrigin(origin, allowedOrigins)) {
        log.warn('Socket.IO browser namespace rejected upgrade: Origin not in allowlist', {
          namespace: 'socketio',
          origin: origin ?? null,
        });
        return refuse(ORIGIN_NOT_ALLOWED);
      }

      const cookieHeader = socket.handshake.headers.cookie;
      if (!cookieHeader) {
        return refuse('No session cookie');
      }

      const headers = new Headers();
      headers.set('cookie', cookieHeader);
      const session = await authInstance.api.getSession({ headers });

      // The server may have closed while the session was looked up.
      if (!session || isSocketIOServerClosed()) {
        return refuse('Invalid session');
      }

      socket.data = {
        userId: session.user.id,
        type: 'browser',
      };
      next();
    } catch {
      refuse('Authentication failed');
    }
  });

  browserNsp.on('connection', (socket: Socket) => {
    // SAFETY: the namespace middleware above admits a socket only after setting
    // socket.data.userId to the session's user id.
    const userId = socket.data.userId as string;

    socket.join(`user:${userId}`);

    log.info('Browser client connected via Socket.IO', {
      namespace: 'socketio',
      userId,
      socketId: socket.id,
      transport: socket.conn.transport.name,
    });

    void reportRunnerStatus(socket, userId, dependencies.presence);

    setupBrowserPtyHandlers(socket, userId, dependencies);
    setupBrowserPtyListRpc(socket, userId, dependencies);
    setupBrowserSessionHandlers(socket, userId, dependencies);
    setupThreadPresenceHandlers(socket, userId);
    setupBrowserV1Negotiation(socket, userId, browserV1Rollout);
    setupBrowserV1Operations(socket, userId, dependencies);
    setupBrowserV1Events(socket, userId);
    setupBrowserV1Interactive(socket, userId, dependencies);
    setupBrowserV1SessionGuard(socket, userId, {
      getSession: (headers) => authInstance.api.getSession({ headers }),
    });

    socket.on('disconnect', (reason) => {
      clearSocketRate(socket.id);
      log.info('Browser client disconnected', {
        namespace: 'socketio',
        userId,
        reason,
      });
    });
  });
}

/** Tell a newly connected browser whether the user has a runner online. */
async function reportRunnerStatus(
  socket: Socket,
  userId: string,
  presence: RunnerPresencePort | undefined,
): Promise<void> {
  let online = false;
  try {
    online = (await presence?.userHasAvailableRunner(userId)) ?? false;
  } catch (error) {
    log.warn('Runner presence lookup failed; reporting offline', {
      namespace: 'socketio',
      userId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  socket.emit('runner:status', { status: online ? 'online' : 'offline' });
}
