import { create } from '@bufbuild/protobuf';
import { createEndpointPolicy, createRealtimeController } from '@funny/client-core';
import { BROWSER_V1_SCHEMA_FINGERPRINT } from '@funny/shared/browser-protocol';
import {
  BrowserCapability,
  DeliveryClass,
  DeliveryMetadataSchema,
  ScopeKind,
  ScopeReferenceSchema,
  StatusCode,
} from '@funny/shared/browser-v1/common';
import { SubscriptionRequestSchema } from '@funny/shared/browser-v1/events';
import { InteractiveEnvelopeSchema } from '@funny/shared/browser-v1/interactive';
import { NegotiationRequestSchema } from '@funny/shared/browser-v1/negotiation';
import { OperationRequestSchema } from '@funny/shared/browser-v1/operations';
import { errorMessage } from '@funny/shared/errors';
import { useEffect } from 'react';
import { io, type Socket } from 'socket.io-client';

import { refreshScopedProjects } from '@/data/git/actions';
import { readProjects } from '@/data/projects/read';
import { resyncDataLayer } from '@/data/resync';
import { readThreadIndex } from '@/data/threads/read';
import {
  recoverBrowserPanelSession,
  retryDisconnectedThreadSession,
} from '@/hooks/dispatch-browser-session-events';
import { parseRoute } from '@/hooks/route-parser';
import { useFocusedThreadId } from '@/hooks/use-focused-thread-id';
import { createClientLogger } from '@/lib/client-logger';
import { EVERY_GIT_HISTORY, notifyGitHistoryChanged } from '@/lib/git-history-invalidation';
import { installBrowserSessionTransport } from '@/lib/realtime/browser-session-realtime';
import { browserSessionEventFromV1 } from '@/lib/realtime/browser-session-v1-events';
import { handleConnectRefusals } from '@/lib/realtime/connect-refusal';
import { createInputOrdinals } from '@/lib/realtime/input-ordinals';
import { createLatestFrameFetcher, FrameFetchError } from '@/lib/realtime/latest-frame-fetcher';
import { notifyIncompatibleProtocol } from '@/lib/realtime/protocol-mismatch';
import { SocketIoClientRealtimePort } from '@/lib/realtime/socketio-realtime-port';
import { metric } from '@/lib/telemetry';
import { focusedThreadId } from '@/lib/thread-focus';
import { clientComposition } from '@/platform/client-composition';
import { useAuthStore } from '@/stores/auth-store';
import { loadLiveBrowserThreads } from '@/stores/browser-live-threads-store';
import { useCircuitBreakerStore } from '@/stores/circuit-breaker-store';
import { loadDesktopThreads } from '@/stores/desktop-threads-loader';
import { useRunnerStatusStore } from '@/stores/runner-status-store';
import { useTerminalStore } from '@/stores/terminal-store';
import { useThreadStore } from '@/stores/thread-store';

import { createSetSync, openThreads } from './open-threads-announcer';
import {
  clearWSDispatchState,
  connectRemoteWS,
  disconnectAllRemote,
  disconnectRemoteWS,
  dispatchRealtimeEvent,
  registerSocketIOHandlers,
  setWSStopped,
  unregisterSocketIOHandlers,
} from './ws-event-dispatch';

const wsLog = createClientLogger('ws');

// Module-level singleton to prevent duplicate connections
// (React StrictMode double-mounts effects in development).
let activeSocket: Socket | null = null;
let activeRealtimePort: SocketIoClientRealtimePort | null = null;
let releaseBrowserTransport: (() => void) | null = null;
let stopRefusalHandling: (() => void) | null = null;
let refCount = 0;
// Tracks whether the socket has fired `connect` at least once this page
// session. The on-connect thread resync recovers events missed *while
// disconnected*, which only applies to RECONNECTS — on the very first connect
// the cold-load path has already fetched every visible thread fresh, so the
// resync is pure redundant work. For a heavy thread (megabytes of inline
// images) that duplicate full-payload refetch + merge forces the whole message
// list to repaint, which the user sees as a second load ("double refresh").
// The threads this browser has open, mirrored to the server for thread-sharing
// presence and streams. Module-level so the on-connect handler can announce them
// again (Socket.IO room membership is lost on disconnect).
const announcedThreads = createSetSync({
  add: (threadId) => announceThread('threadOpen', threadId),
  remove: (threadId) => announceThread('threadClose', threadId),
});
// The containers the open remote threads stream from.
const remoteContainers = createSetSync({ add: connectRemoteWS, remove: disconnectRemoteWS });
// Deferred teardown handle — coalesces StrictMode/HMR remount cycles so we
// don't tear down a still-handshaking socket and re-run the heavy on-connect
// refresh path on every Vite HMR update.
let teardownTimer: ReturnType<typeof setTimeout> | null = null;
const terminalInputOrdinals = createInputOrdinals();
const TEARDOWN_DEFER_MS = 100;
const RECONNECT_DELAY_MS = 2_000;
const RECONNECT_DELAY_MAX_MS = 10_000;

async function authorizedResourceBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url, { credentials: 'include', cache: 'no-store' });
  if (!response.ok) throw new FrameFetchError(response.status);
  return new Uint8Array(await response.arrayBuffer());
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function announceThread(operation: 'threadOpen' | 'threadClose', threadId: string): void {
  void activeRealtimePort?.operate(
    create(OperationRequestSchema, {
      metadata: { requestId: `${operation}:${crypto.randomUUID()}` },
      operation: { case: operation, value: { threadId } },
    }),
  );
}

function syncOpenThreads(): void {
  const threads = openThreads(useThreadStore.getState());
  announcedThreads.sync(new Set(threads.map((thread) => thread.id)));
  remoteContainers.sync(
    new Set(
      threads.flatMap((thread) =>
        thread.runtime === 'remote' && thread.containerUrl ? thread.containerUrl : [],
      ),
    ),
  );
}

function connect() {
  setWSStopped(false);

  const url = createEndpointPolicy(clientComposition.platform.transport.environment).realtimeOrigin;

  const socket = io(url, {
    withCredentials: true,
    reconnection: true,
    reconnectionDelay: RECONNECT_DELAY_MS,
    reconnectionDelayMax: RECONNECT_DELAY_MAX_MS,
    transports: ['websocket', 'polling'],
  });

  activeSocket = socket;
  notifyActiveWSChanged();
  const realtimePort = new SocketIoClientRealtimePort(socket);
  activeRealtimePort = realtimePort;
  releaseBrowserTransport = installBrowserSessionTransport({
    connected: () => socket.connected,
    sendInteractive: (message) => realtimePort.sendInteractive(message),
  });
  realtimePort.start();
  realtimePort.onApplicationEvent((event) => {
    const payload = event.payload;
    if (payload.case === 'user') {
      const data = payload.value.data ?? {};
      const threadId = isString(data.threadId) ? data.threadId : '';
      dispatchRealtimeEvent(payload.value.eventType, threadId, data);
    }
  });
  const browserFrames = createLatestFrameFetcher<Uint8Array>({
    fetch: authorizedResourceBytes,
    deliver: (sessionId, data) =>
      dispatchRealtimeEvent('browser-session:frame', '', { sessionId, data }),
    onError: (error, lost) =>
      wsLog.warn('browser.v1 frame resource unavailable', {
        lost,
        error: error instanceof Error ? error.message : String(error),
      }),
  });
  const handleBrowserFrame = (
    sessionId: string,
    frame: { data: Uint8Array; frame?: { authorizedUrl?: string } },
  ) => {
    if (frame.data.byteLength > 0) {
      dispatchRealtimeEvent('browser-session:frame', '', { sessionId, data: frame.data });
      return;
    }
    const frameUrl = frame.frame?.authorizedUrl;
    if (frameUrl) browserFrames.push(sessionId, frameUrl);
  };
  realtimePort.onInteractive((message) => {
    const payload = message.payload;
    if (payload.case === 'terminal') {
      const terminal = payload.value;
      switch (terminal.payload.case) {
        case 'output':
          dispatchRealtimeEvent('pty:data', '', {
            ptyId: terminal.terminalId,
            data: new TextDecoder().decode(terminal.payload.value.data),
          });
          break;
        case 'exit':
          dispatchRealtimeEvent('pty:exit', '', {
            ptyId: terminal.terminalId,
            exitCode: terminal.payload.value.exitCode ?? null,
          });
          break;
        case 'error':
          dispatchRealtimeEvent('pty:error', '', {
            ptyId: terminal.terminalId,
            error: terminal.payload.value.status?.message ?? 'Terminal failed',
          });
          break;
      }
      return;
    }
    if (payload.case === 'browserSession') {
      const browser = payload.value;
      if (browser.payload.case === 'frame') {
        handleBrowserFrame(browser.browserSessionId, browser.payload.value);
        return;
      }
      const event = browserSessionEventFromV1(browser, message.metadata?.requestId);
      if (event) dispatchRealtimeEvent(event.type, '', event.data);
    }
  });
  realtimePort.onRecoveryRequired((scope) => {
    wsLog.warn('browser.v1 authoritative resynchronization required', {
      scope: ScopeKind[scope.kind] ?? String(scope.kind),
    });
    if (scope.kind === ScopeKind.USER) {
      void useThreadStore.getState().loadSharedThreads();
      recoverBrowserPanelSession();
      void loadLiveBrowserThreads();
      void loadDesktopThreads();
    }
    if (scope.kind === ScopeKind.THREAD_STREAM || scope.kind === ScopeKind.THREAD_PRESENCE) {
      void useThreadStore.getState().resyncThread(scope.id);
    }
  });

  socket.on('connect', () => {
    const transport = socket.io.engine?.transport?.name ?? 'unknown';
    wsLog.info('Socket.IO connected', { transport });
    // Permanent metric: in prod we want to know if the user landed on
    // long-polling (reverse-proxy without WS upgrade) — that's the most
    // common cause of trailing `agent:result` events going missing.
    metric('ws.connected', 1, { unit: '1', attributes: { transport } });
    // Realtime events are not replayed on (re)connect: ask the runner which
    // threads hold a live browser so the sidebar marks survive a reload.
    void loadLiveBrowserThreads();
    void loadDesktopThreads();
    void realtimePort
      .negotiate(
        create(NegotiationRequestSchema, {
          supportedVersions: [{ major: 1, minor: 0 }],
          generatedSchemaFingerprint: BROWSER_V1_SCHEMA_FINGERPRINT,
          capabilities: [
            BrowserCapability.OPERATIONS,
            BrowserCapability.EVENTS,
            BrowserCapability.TERMINAL,
            BrowserCapability.BROWSER_SESSION,
            BrowserCapability.CURSOR_RECOVERY,
            BrowserCapability.BINARY_POLLING,
          ],
          client: {
            instanceId: crypto.randomUUID(),
            applicationVersion: 'browser-client',
            deployment: clientComposition.platform.transport.environment.hostMode,
          },
        }),
      )
      .then((outcome) => {
        wsLog.info('browser.v1 negotiation completed', {
          status: outcome.outcome.case,
          representation: 'legacy',
        });
        if (outcome.outcome.case === 'success') {
          const userId = useAuthStore.getState().user?.id;
          if (userId) {
            const scope = create(ScopeReferenceSchema, { kind: ScopeKind.USER, id: userId });
            void realtimePort.subscribeScope(
              create(SubscriptionRequestSchema, {
                scope,
                cursor: outcome.outcome.value.acceptedCursors.find(
                  (cursor) => cursor.scope?.kind === scope.kind && cursor.scope.id === scope.id,
                ),
              }),
            );
          }
          retryDisconnectedThreadSession();
        } else if (
          outcome.outcome.case === 'status' &&
          outcome.outcome.value.code === StatusCode.INCOMPATIBLE
        ) {
          notifyIncompatibleProtocol(outcome.outcome.value.message);
        }
      })
      .catch((error) => {
        wsLog.warn('browser.v1 negotiation unavailable; continuing with legacy realtime', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    // Track transport upgrades (polling → websocket) so we can correlate
    // dropped trailing events with sockets that never finished upgrading.
    const engine = socket.io.engine;
    const handleTransportUpgrade = (t: any) => {
      const name = isString(t) ? t : (t?.name ?? 'unknown');
      wsLog.info('Socket.IO transport upgraded', { transport: name });
      metric('ws.transport_upgrade', 1, { unit: '1', attributes: { transport: name } });
    };
    engine?.on('upgrade', handleTransportUpgrade);

    useCircuitBreakerStore.getState().recordSuccess();
    // Only resync threads on RECONNECT. On the initial connect the cold-load
    // path already fetched everything fresh; resyncing here would refetch the
    // active thread's full payload a second time and repaint the message list
    // — visible as a "double refresh" on heavy threads (large inline images).
    realtimeController.handleConnected();
    // Re-sync git status — do NOT reset cooldowns; the increased cooldown (5s)
    // naturally throttles the thundering herd. WS git:status events will
    // invalidate specific keys when the server pushes fresh data.
    // Only the projects a mounted view shows threads of.
    refreshScopedProjects();

    useTerminalStore.getState().resetSessionsChecked();
    // Reset runner readiness so we re-evaluate on this fresh connection — the
    // server emits the current `runner:status` to every browser-connect.
    useRunnerStatusStore.getState().reset();

    // Announce the open threads again so the server re-joins us to their
    // presence/stream rooms — room membership is lost across a reconnect.
    for (const threadId of announcedThreads.current()) announceThread('threadOpen', threadId);

    // Ack-based RPC: ask the server for the active PTY sessions and get a
    // single deterministic response — `{ status, sessions }`. Re-issued each
    // time the runner transitions to online so reconnects refresh tabs.
    let inflight = false;
    const requestPtyList = async () => {
      if (inflight) return;
      inflight = true;
      try {
        const outcome = await realtimePort.operate(
          create(OperationRequestSchema, {
            metadata: { requestId: `pty-list:${crypto.randomUUID()}` },
            operation: { case: 'ptyList', value: {} },
          }),
        );
        const result = outcome.outcome;
        const sessions =
          result.case === 'success' && result.value.result.case === 'ptyList'
            ? result.value.result.value.terminals
            : [];
        if (sessions.length > 0) {
          const projects = readProjects();
          useTerminalStore.getState().restoreTabs(
            sessions,
            projects.map((p: any) => ({ id: p.id, path: p.path })),
          );
        } else {
          useTerminalStore.getState().markSessionsChecked();
        }
        wsLog.info('pty:list realtime operation completed', {
          status: result.case,
          count: sessions.length,
        });
      } catch (err) {
        wsLog.warn('pty:list RPC failed', {
          error: errorMessage(err),
        });
        useTerminalStore.getState().markSessionsChecked();
      } finally {
        inflight = false;
      }
    };

    const unsubRunnerStatus = useRunnerStatusStore.subscribe((state, prev) => {
      if (state.status === 'online' && prev.status !== 'online') void requestPtyList();
    });
    if (useRunnerStatusStore.getState().status === 'online') void requestPtyList();

    socket.once('disconnect', () => {
      engine?.off('upgrade', handleTransportUpgrade);
      unsubRunnerStatus();
    });
  });

  socket.on('disconnect', (reason) => {
    wsLog.info('Socket.IO disconnected', { reason });
    useRunnerStatusStore.getState().reset();
    if (reason === 'io server disconnect') {
      import('@/stores/auth-store').then(({ useAuthStore }) => {
        useAuthStore.getState().logout();
      });
    }
  });

  socket.on('connect_error', (err) => {
    wsLog.error('Socket.IO connect error', { error: err.message });
  });
  stopRefusalHandling = handleConnectRefusals(socket, {
    firstMs: RECONNECT_DELAY_MS,
    maxMs: RECONNECT_DELAY_MAX_MS,
  });

  registerSocketIOHandlers(socket);
}

function teardown() {
  setWSStopped(true);
  remoteContainers.sync(new Set());
  disconnectAllRemote();
  clearWSDispatchState();
  releaseBrowserTransport?.();
  releaseBrowserTransport = null;
  stopRefusalHandling?.();
  stopRefusalHandling = null;
  if (activeSocket) {
    activeRealtimePort?.stop();
    activeRealtimePort = null;
    unregisterSocketIOHandlers(activeSocket);
    activeSocket.disconnect();
    activeSocket = null;
    notifyActiveWSChanged();
  }
}

// Throttle resyncs triggered by visibility/focus events so rapid tab swaps
// don't fan out into multiple simultaneous refresh storms.
// Routes that don't read thread data — skipping resync on these saves the
// N+1 listThreads requests fired by refreshLoadedThreadLists. When the user
// navigates back to a thread-bearing route, that route's own load path
// re-fetches; WS events still update threadsById in the background.
function routeNeedsThreadResync(pathname: string): boolean {
  const route = parseRoute(pathname);
  return !(
    route.settingsPage ||
    route.preferencesPage ||
    route.addProject ||
    route.scratchNew ||
    route.externalClaudeSessionId
  );
}

/**
 * Whether the on-`connect` handler should run the (expensive) thread resync.
 *
 * Gated on `isReconnect`: the resync only recovers events missed while the
 * socket was down, so it's needed on reconnects but is pure redundant work on
 * the initial connect — the cold-load path already fetched every visible
 * thread. Skipping it on first connect avoids a duplicate full-payload refetch
 * of the active thread (the "double refresh" symptom on heavy threads).
 */
export function shouldResyncThreadsOnConnect(isReconnect: boolean, pathname: string): boolean {
  return isReconnect && routeNeedsThreadResync(pathname);
}

function refreshThreadsOnFocus(reason: 'visibility' | 'focus') {
  wsLog.info('Tab regained focus — resyncing threads', { reason });
  const store = useThreadStore.getState();
  // The focused thread (its messages), then the last changed threads of every
  // project in one request, instead of the thread list of each project.
  const focused = focusedThreadId();
  if (focused) void store.refreshThread(focused, { reuseSnapshot: true });
  if (readThreadIndex().sharedThreadIds.length > 0) void store.loadSharedThreads();
  void store.refreshRecentThreads();
}

const realtimeController = createRealtimeController({
  lifecycle: clientComposition.platform.lifecycle,
  navigation: clientComposition.platform.navigation,
  connected: () => activeSocket?.connected === true,
  routeEligible: routeNeedsThreadResync,
  clock: Date.now,
  // Reconnects always resync immediately; while the socket stays connected,
  // avoid re-downloading full thread histories on rapid Alt+Tab focus changes.
  minimumFocusIntervalMs: 30_000,
  actions: {
    refreshForFocus: refreshThreadsOnFocus,
    refreshForReconnect: () => {
      // The commit graph is not a query: tell it the change it may have missed.
      notifyGitHistoryChanged(EVERY_GIT_HISTORY);
      const store = useThreadStore.getState();
      return Promise.all([
        store.resyncLoadedThreads(),
        store.refreshLoadedThreadLists(),
        resyncDataLayer(),
      ]);
    },
    skipped(reason, cause) {
      if (cause === 'route') {
        wsLog.debug('Skipping focus resync — route does not display thread data', { reason });
      }
    },
  },
});

export function useWS() {
  useEffect(() => {
    if (teardownTimer) {
      clearTimeout(teardownTimer);
      teardownTimer = null;
    }
    refCount += 1;
    if (refCount === 1 && !activeSocket) connect();

    // Announce the open threads (presence, shared streams) and hold the remote
    // containers' own connections, as columns load and unload.
    const unsub = useThreadStore.subscribe(syncOpenThreads);
    const stopRealtimeController = realtimeController.start();

    return () => {
      unsub();
      stopRealtimeController();
      refCount -= 1;
      if (refCount === 0) {
        // Defer teardown so StrictMode/HMR remounts (which fire cleanup then
        // immediately re-run the effect) cancel the disconnect instead of
        // tearing down the live socket mid-handshake.
        if (teardownTimer) clearTimeout(teardownTimer);
        teardownTimer = setTimeout(() => {
          teardownTimer = null;
          if (refCount === 0) teardown();
        }, TEARDOWN_DEFER_MS);
      }
    };
  }, []);

  // Leaving a thread for a page with none changes nothing in the store.
  const focusedId = useFocusedThreadId();
  useEffect(syncOpenThreads, [focusedId]);
}

/** Get the active Socket.IO instance (for sending messages from components) */
export function getActiveWS(): Socket | null {
  return activeSocket;
}

const activeWSListeners = new Set<(socket: Socket | null) => void>();

/**
 * Be told when the active socket instance is created or torn down. Listeners
 * that bind to socket events must re-bind here: a teardown (HMR, last
 * `useWS` unmount) replaces the instance, and the old one never reconnects.
 */
export function subscribeActiveWS(listener: (socket: Socket | null) => void): () => void {
  activeWSListeners.add(listener);
  return () => activeWSListeners.delete(listener);
}

function notifyActiveWSChanged(): void {
  for (const listener of activeWSListeners) listener(activeSocket);
}

export type TerminalRealtimeCommand =
  | {
      case: 'spawn';
      cwd: string;
      cols: number;
      rows: number;
      projectId?: string;
      label?: string;
      shell?: string;
      scratchThreadId?: string;
      sandboxThreadId?: string;
    }
  | { case: 'write'; data: string }
  | { case: 'resize'; cols: number; rows: number }
  | { case: 'signal'; signal: string }
  | { case: 'rename'; title: string }
  | { case: 'reconnect'; lastSeenOutputSequence: bigint }
  | { case: 'restore' }
  | { case: 'close'; reason?: string };

/** Send terminal traffic through the negotiated realtime port with legacy rollback parity. */
export function sendTerminalRealtime(
  terminalId: string,
  command: TerminalRealtimeCommand,
): boolean {
  if (!activeRealtimePort || !activeSocket?.connected) return false;
  let deliveryClass: DeliveryClass;
  let payload: any;
  switch (command.case) {
    case 'spawn':
      deliveryClass = DeliveryClass.SNAPSHOT_RECOVERABLE;
      payload = {
        case: 'spawn',
        value: {
          terminalId,
          cwd: command.cwd,
          columns: command.cols,
          rows: command.rows,
          projectId: command.projectId,
          label: command.label,
          shell: command.shell,
          scratchThreadId: command.scratchThreadId,
          sandboxThreadId: command.sandboxThreadId,
        },
      };
      break;
    case 'write': {
      deliveryClass = DeliveryClass.AT_MOST_ONCE;
      const ordinal = terminalInputOrdinals.next(terminalId);
      payload = {
        case: 'write',
        value: { inputOrdinal: ordinal, data: new TextEncoder().encode(command.data) },
      };
      break;
    }
    case 'resize':
      deliveryClass = DeliveryClass.COALESCIBLE;
      payload = { case: 'resize', value: { columns: command.cols, rows: command.rows } };
      break;
    case 'signal':
      deliveryClass = DeliveryClass.AT_MOST_ONCE;
      payload = { case: 'signal', value: { signal: command.signal } };
      break;
    case 'rename':
      deliveryClass = DeliveryClass.COALESCIBLE;
      payload = { case: 'rename', value: { title: command.title } };
      break;
    case 'reconnect':
      deliveryClass = DeliveryClass.SNAPSHOT_RECOVERABLE;
      payload = {
        case: 'reconnect',
        value: { lastSeenOutputSequence: command.lastSeenOutputSequence },
      };
      break;
    case 'restore':
      deliveryClass = DeliveryClass.SNAPSHOT_RECOVERABLE;
      payload = { case: 'restore', value: {} };
      break;
    case 'close':
      deliveryClass = DeliveryClass.DURABLE;
      payload = { case: 'close', value: { reason: command.reason ?? 'user' } };
      break;
  }
  activeRealtimePort.sendInteractive(
    create(InteractiveEnvelopeSchema, {
      delivery: create(DeliveryMetadataSchema, { deliveryClass }),
      payload: { case: 'terminal', value: { terminalId, payload } },
    }),
  );
  return true;
}

// ── HMR cleanup ─────────────────────────────────────────────────
// Vite re-evaluates this module on hot updates. The `useWS` React effect
// only re-runs on component unmount, NOT on module replacement — so the
// `activeSocket` from the previous module instance stays alive with its
// (now-stale) listeners pointing at the previous `ws-event-dispatch`
// module. That produces ghost handlers running in parallel with the live
// ones: each WS event is dispatched N times, and the ghosts' stale
// `useThreadStore` closures `set()` over the live store with empty
// activeThread snapshots — wiping the assistant text bubble right after
// it was applied. Tearing the socket down on dispose forces a clean
// reconnect on the next module evaluation.
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    refCount = 0;
    if (teardownTimer) {
      clearTimeout(teardownTimer);
      teardownTimer = null;
    }
    teardown();
  });
}
