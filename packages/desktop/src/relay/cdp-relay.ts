import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';

import { WebSocketServer, type WebSocket } from 'ws';

import {
  cdpRequestSchema,
  targetIdParamsSchema,
  sessionIdParamsSchema,
  contextIdParamsSchema,
  createTargetParamsSchema,
  cancelDownloadParamsSchema,
  downloadBehaviorParamsSchema,
  setCookiesParamsSchema,
} from './cdp-params.js';
import { fromCdpCookie, toCdpCookie } from './cookies.js';
import { readRelayDescriptor, removeRelayDescriptor, writeRelayDescriptor } from './descriptor.js';
import { runFunnyCommand } from './funny-commands.js';
import { parseRelayPath, scopeAdapterToProfile } from './profile-scope.js';
import { TabScreencasts } from './tab-screencast.js';
import {
  DEFAULT_BROWSER_CONTEXT_ID,
  DEFAULT_PROFILE_KEY,
  MAX_RELAY_MESSAGE_BYTES,
  type CdpCookieParam,
  type CdpPayload,
  type ProfileAdapter,
  type ProfileKey,
  type RelayAdapter,
  type RelayDescriptor,
  type RelayTab,
  type RelayTargetInfo,
} from './types.js';

interface ClientSessionBinding {
  tab: RelayTab;
  childSessionId?: string;
}

/** A client of a tab's root session: a page WebSocket, or a browser connection's flat session. */
type ScreencastViewer = WebSocket | ClientSessionBinding;

interface BrowserClientState {
  /** The relay adapter as this connection's profile sees it. */
  adapter: ProfileAdapter;
  profileKey: ProfileKey;
  sessions: Map<string, ClientSessionBinding>;
  browserSessions: Set<string>;
  autoAttach: boolean;
  autoAttachSessionId?: string;
  /** The connection asked for download events (`Browser.setDownloadBehavior`). */
  downloadEvents: boolean;
  discover: boolean;
}

type BrowserMethodHandler = (
  ws: WebSocket,
  params: CdpPayload,
  sessionId?: string,
) => Promise<CdpPayload> | CdpPayload;

function targetInfoOf(tab: RelayTab, attached: boolean): RelayTargetInfo {
  const info: RelayTargetInfo = {
    targetId: tab.targetId,
    type: 'page',
    title: tab.isDestroyed() ? '' : tab.getTitle(),
    url: tab.isDestroyed() ? 'about:blank' : tab.getUrl() || 'about:blank',
    attached,
    canAccessOpener: false,
    browserContextId: tab.browserContextId ?? DEFAULT_BROWSER_CONTEXT_ID,
  };
  // A popup names the tab that opened it, as Chromium's `Target.targetCreated` does.
  if (tab.openerId) info.openerId = tab.openerId;
  return info;
}

function normalizeContextId(raw: string | undefined): string | undefined {
  if (!raw || raw === DEFAULT_BROWSER_CONTEXT_ID) {
    return undefined;
  }
  return raw;
}

export interface CdpRelayServerOptions {
  instanceId: string;
  adapter: RelayAdapter;
  dataDir?: string;
  /**
   * More directories to write the descriptor in: in dev mode, the data
   * directory of a runner the app did not start (`relayDescriptorDirs`).
   */
  extraDescriptorDirs?: string[];
  token?: string;
  onUnknownMethod?: (method: string) => void;
}

export class CdpRelayServer {
  readonly token: string;
  private readonly instanceId: string;
  private readonly adapter: RelayAdapter;
  private readonly dataDir?: string;
  private readonly extraDescriptorDirs: string[];
  private readonly onUnknownMethod?: (method: string) => void;

  private httpServer: Server | null = null;
  private wss: WebSocketServer | null = null;
  private port = 0;

  private readonly browserClients = new Map<WebSocket, BrowserClientState>();
  private readonly pageClients = new Map<string, Set<WebSocket>>();
  private readonly hookedTabs = new WeakSet<RelayTab>();
  /** Each tab's screencast, kept per client over the tab's one CDP session (`tab-screencast.ts`). */
  private readonly screencasts = new TabScreencasts<ScreencastViewer>();
  private readonly browserHandlers: Map<string, BrowserMethodHandler>;

  constructor(opts: CdpRelayServerOptions) {
    this.instanceId = opts.instanceId;
    this.adapter = opts.adapter;
    this.dataDir = opts.dataDir;
    this.extraDescriptorDirs = opts.extraDescriptorDirs ?? [];
    this.token = opts.token ?? randomBytes(32).toString('hex');
    this.onUnknownMethod = opts.onUnknownMethod;
    this.browserHandlers = this.buildBrowserHandlers();
  }

  getEndpoint(): string {
    return `http://127.0.0.1:${this.port}/${this.token}`;
  }

  getPageWebSocketUrl(targetId: string): string {
    return `ws://127.0.0.1:${this.port}/${this.token}/devtools/page/${targetId}`;
  }

  async start(): Promise<RelayDescriptor> {
    if (this.httpServer) {
      throw new Error('CDP relay server is already started.');
    }

    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: MAX_RELAY_MESSAGE_BYTES,
    });

    this.httpServer = createServer((req, res) => {
      this.handleHttpRequest(req, res);
    });

    this.httpServer.on('upgrade', (req, socket, head) => {
      this.handleUpgrade(req, socket, head);
    });

    await new Promise<void>((resolve, reject) => {
      this.httpServer!.once('error', reject);
      this.httpServer!.listen({ host: '127.0.0.1', port: 0 }, () => {
        // SAFETY: `address()` returns AddressInfo for a TCP server inside its listening callback.
        const addr = this.httpServer!.address() as AddressInfo;
        this.port = addr.port;
        resolve();
      });
    });

    for (const tab of this.adapter.listTabs()) {
      this.hookTabDebugger(tab);
    }

    const descriptor: RelayDescriptor = {
      version: 1,
      instanceId: this.instanceId,
      pid: process.pid,
      endpoint: this.getEndpoint(),
      port: this.port,
      token: this.token,
      startedAt: new Date().toISOString(),
    };

    if (this.dataDir) {
      writeRelayDescriptor(this.dataDir, descriptor);
    }
    for (const dir of this.extraDescriptorDirs) writeRelayDescriptor(dir, descriptor);

    return descriptor;
  }

  /** Notify connected relay clients that a new embedded tab was created. */
  announceTab(tab: RelayTab): void {
    // A tab closed while it was still loading is never announced.
    if (tab.isDestroyed()) return;
    this.hookTabDebugger(tab);
    for (const [ws, state] of this.browserClients) {
      // Only the connections of the tab's own profile learn about it.
      if (!state.adapter.getTab(tab.targetId)) continue;
      if (state.discover) {
        this.sendJson(ws, {
          method: 'Target.targetCreated',
          params: { targetInfo: targetInfoOf(tab, false) },
        });
      }
      if (state.autoAttach) {
        this.attachClientToTab(ws, state, tab, false, state.autoAttachSessionId);
      }
    }
  }

  /**
   * A download of a profile's tab: send the CDP event to that profile's
   * connections that asked for download events, on their browser sessions.
   */
  broadcastDownloadEvent(profileKey: ProfileKey, method: string, params: CdpPayload): void {
    for (const [ws, state] of this.browserClients) {
      if (state.profileKey !== profileKey || !state.downloadEvents) continue;
      if (state.browserSessions.size === 0) this.sendJson(ws, { method, params });
      for (const sessionId of state.browserSessions)
        this.sendJson(ws, { sessionId, method, params });
    }
  }

  /** Notify connected relay clients that an embedded tab was closed or destroyed. */
  notifyTabDestroyed(targetId: string, profileKey: ProfileKey): void {
    const directClients = this.pageClients.get(targetId);
    if (directClients) {
      for (const ws of directClients) {
        ws.close(1001, 'Target closed');
      }
      this.pageClients.delete(targetId);
    }

    // Only the tab's own profile hears of its end.
    for (const [ws, state] of this.browserClients) {
      if (state.profileKey !== profileKey) continue;
      for (const [sid, entry] of [...state.sessions]) {
        if (entry.tab.targetId !== targetId) continue;
        state.sessions.delete(sid);
        this.sendJson(ws, {
          method: 'Target.detachedFromTarget',
          params: { sessionId: sid, targetId },
        });
      }
      if (state.discover) {
        this.sendJson(ws, {
          method: 'Target.targetDestroyed',
          params: { targetId },
        });
      }
    }
  }

  async close(): Promise<void> {
    if (this.dataDir) {
      removeRelayDescriptor(this.dataDir);
    }
    // Another desktop instance may have taken over a shared directory since.
    for (const dir of this.extraDescriptorDirs) {
      if (readRelayDescriptor(dir)?.instanceId === this.instanceId) removeRelayDescriptor(dir);
    }

    for (const ws of this.browserClients.keys()) {
      ws.close(1001, 'Relay shutting down');
    }
    this.browserClients.clear();

    for (const clients of this.pageClients.values()) {
      for (const ws of clients) {
        ws.close(1001, 'Relay shutting down');
      }
    }
    this.pageClients.clear();

    if (this.wss) {
      await new Promise<void>((resolve) => this.wss!.close(() => resolve()));
      this.wss = null;
    }
    if (this.httpServer) {
      await new Promise<void>((resolve) => this.httpServer!.close(() => resolve()));
      this.httpServer = null;
    }
  }

  /** The relay base URL of a profile (the default profile has no segment). */
  private profileBase(scheme: 'http' | 'ws', profileKey: ProfileKey): string {
    const base = `${scheme}://127.0.0.1:${this.port}/${this.token}`;
    return profileKey === DEFAULT_PROFILE_KEY ? base : `${base}/profile/${profileKey}`;
  }

  private adapterFor(profileKey: ProfileKey): ProfileAdapter {
    return scopeAdapterToProfile(this.adapter, profileKey);
  }

  /** The cookie session a Storage command names, in the connection's profile. */
  private contextSession(ws: WebSocket, params: CdpPayload) {
    const parsed = contextIdParamsSchema.safeParse(params);
    return this.scoped(ws).getSessionForContext(
      normalizeContextId(parsed.success ? parsed.data.browserContextId : undefined),
    );
  }

  /** The adapter scoped to the profile of a browser connection. */
  private scoped(ws: WebSocket): ProfileAdapter {
    const state = this.browserClients.get(ws);
    if (!state) throw new CdpProtocolError(-32000, 'Unknown relay connection');
    return state.adapter;
  }

  private handleHttpRequest(req: IncomingMessage, res: ServerResponse): void {
    const parsedPath = parseRelayPath(req.url, this.token);
    if (parsedPath === null) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    const { rest, profileKey } = parsedPath;
    const adapter = this.adapterFor(profileKey);

    if (rest === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, instanceId: this.instanceId }));
      return;
    }

    if (rest === '/json/version') {
      const version = this.adapter.getVersion();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          Browser: version.product,
          'Protocol-Version': version.protocolVersion,
          'User-Agent': version.userAgent,
          'V8-Version': version.jsVersion,
          webSocketDebuggerUrl: `${this.profileBase('ws', profileKey)}/devtools/browser`,
        }),
      );
      return;
    }

    if (rest === '/json/list' || rest === '/json') {
      const targets = adapter
        .listTabs()
        .filter((tab) => !tab.isDestroyed())
        .map((tab) => ({
          id: tab.targetId,
          type: 'page',
          title: tab.getTitle(),
          url: tab.getUrl() || 'about:blank',
          webSocketDebuggerUrl: `${this.profileBase('ws', profileKey)}/devtools/page/${tab.targetId}`,
        }));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(targets));
      return;
    }

    if (req.method === 'POST' && rest === '/clear-profile') {
      void (async () => {
        if (adapter.clearProfile) {
          await adapter.clearProfile();
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      })();
      return;
    }

    res.writeHead(404);
    res.end();
  }

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const parsedPath = parseRelayPath(req.url, this.token);
    if (parsedPath === null) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    const { rest, profileKey } = parsedPath;

    if (rest === '/devtools/browser') {
      this.wss!.handleUpgrade(req, socket, head, (ws) => {
        this.attachBrowserClient(ws, profileKey);
      });
      return;
    }

    if (rest.startsWith('/devtools/page/')) {
      const targetId = rest.slice('/devtools/page/'.length);
      const tab = this.adapterFor(profileKey).getTab(targetId);
      if (!tab || tab.isDestroyed()) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }
      this.wss!.handleUpgrade(req, socket, head, (ws) => {
        this.attachPageClient(ws, tab);
      });
      return;
    }

    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
  }

  private attachBrowserClient(ws: WebSocket, profileKey: ProfileKey): void {
    const state: BrowserClientState = {
      adapter: this.adapterFor(profileKey),
      profileKey,
      sessions: new Map(),
      browserSessions: new Set(),
      autoAttach: false,
      discover: false,
      downloadEvents: false,
    };
    this.browserClients.set(ws, state);

    ws.on('close', () => {
      this.browserClients.delete(ws);
      for (const binding of state.sessions.values()) this.endScreencast(binding);
    });

    ws.on('message', (raw) => {
      void this.handleBrowserMessage(ws, state, raw.toString());
    });
  }

  private attachPageClient(ws: WebSocket, tab: RelayTab): void {
    this.hookTabDebugger(tab);
    let set = this.pageClients.get(tab.targetId);
    if (!set) {
      set = new Set();
      this.pageClients.set(tab.targetId, set);
    }
    set.add(ws);

    ws.on('close', () => {
      this.screencasts.of(tab).remove(ws);
      set?.delete(ws);
      if (set && set.size === 0) {
        this.pageClients.delete(tab.targetId);
      }
    });

    ws.on('message', (raw) => {
      void this.handleDirectPageMessage(ws, tab, raw.toString());
    });
  }

  private hookTabDebugger(tab: RelayTab): void {
    if (this.hookedTabs.has(tab)) return;
    this.hookedTabs.add(tab);

    if (!tab.cdp.isAttached()) {
      tab.cdp.attach('1.3');
    }

    tab.cdp.on('message', (_event, method, params, childSessionId) => {
      this.dispatchTabDebuggerEvent(tab, method, params, childSessionId);
    });
  }

  private dispatchTabDebuggerEvent(
    tab: RelayTab,
    method: string,
    params: CdpPayload,
    childSessionId: string,
  ): void {
    this.screencasts.noteEvent(tab, method, params, childSessionId);
    const directClients = childSessionId ? undefined : this.pageClients.get(tab.targetId);
    for (const ws of directClients ?? []) {
      if (this.screencasts.receives(tab, ws, method, childSessionId))
        this.sendJson(ws, { method, params });
    }

    for (const [ws, state] of this.browserClients) {
      this.forwardEventToBrowserClient(ws, state, tab, method, params, childSessionId);
    }
  }

  private syncChildSessionBinding(
    state: BrowserClientState,
    tab: RelayTab,
    method: string,
    paramSessionId: string | undefined,
  ): void {
    if (!paramSessionId) return;
    if (method === 'Target.attachedToTarget') {
      state.sessions.set(paramSessionId, { tab, childSessionId: paramSessionId });
    } else if (method === 'Target.detachedFromTarget') {
      state.sessions.delete(paramSessionId);
    }
  }

  private forwardEventToBrowserClient(
    ws: WebSocket,
    state: BrowserClientState,
    tab: RelayTab,
    method: string,
    params: CdpPayload,
    childSessionId: string,
  ): void {
    const childSidParsed = sessionIdParamsSchema.safeParse(params);
    const paramSessionId = childSidParsed.success ? childSidParsed.data.sessionId : undefined;

    for (const [sid, entry] of state.sessions) {
      if (entry.tab !== tab || (entry.childSessionId ?? '') !== childSessionId) {
        continue;
      }
      if (!this.screencasts.receives(tab, entry, method, childSessionId)) continue;
      this.syncChildSessionBinding(state, tab, method, paramSessionId);
      this.sendJson(ws, { sessionId: sid, method, params });
    }
  }

  private sendJson(ws: WebSocket, payload: CdpPayload): void {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  private attachClientToTab(
    ws: WebSocket,
    state: BrowserClientState,
    tab: RelayTab,
    waitingForDebugger: boolean,
    parentSessionId?: string,
  ): string {
    this.hookTabDebugger(tab);
    const sessionId = randomUUID().replace(/-/g, '').toUpperCase();
    state.sessions.set(sessionId, { tab });
    const msg: CdpPayload = {
      method: 'Target.attachedToTarget',
      params: {
        sessionId,
        targetInfo: targetInfoOf(tab, true),
        waitingForDebugger,
      },
    };
    if (parentSessionId) msg.sessionId = parentSessionId;
    this.sendJson(ws, msg);
    return sessionId;
  }

  private async handleDirectPageMessage(
    ws: WebSocket,
    tab: RelayTab,
    rawText: string,
  ): Promise<void> {
    const req = this.parseCdpRequest(rawText);
    if (!req) return;
    try {
      if (tab.isDestroyed()) throw new Error('Target closed');
      const result =
        runFunnyCommand(tab, req.method, req.params) ??
        (await this.screencasts.send(tab, ws, req.method, req.params ?? {}, req.sessionId));
      this.sendJson(ws, { id: req.id, result: result ?? {} });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.sendJson(ws, { id: req.id, error: { code: -32000, message } });
    }
  }

  private async executeBrowserOrTabRequest(
    ws: WebSocket,
    state: BrowserClientState,
    method: string,
    params: CdpPayload,
    sessionId?: string,
  ): Promise<CdpPayload> {
    if (sessionId && !state.browserSessions.has(sessionId)) {
      return this.sendToTabSession(state, sessionId, method, params);
    }
    return this.dispatchBrowserCommand(ws, method, params, sessionId);
  }

  private async handleBrowserMessage(
    ws: WebSocket,
    state: BrowserClientState,
    rawText: string,
  ): Promise<void> {
    const req = this.parseCdpRequest(rawText);
    if (!req) return;

    const reply: CdpPayload = { id: req.id };
    if (req.sessionId) reply.sessionId = req.sessionId;

    try {
      reply.result = await this.executeBrowserOrTabRequest(
        ws,
        state,
        req.method,
        req.params ?? {},
        req.sessionId,
      );
    } catch (error) {
      const code = error instanceof CdpProtocolError ? error.code : -32000;
      const message = error instanceof Error ? error.message : String(error);
      reply.error = { code, message };
    }

    this.sendJson(ws, reply);
  }

  private parseCdpRequest(rawText: string) {
    try {
      const parsed = cdpRequestSchema.safeParse(JSON.parse(rawText));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  private async sendToTabSession(
    state: BrowserClientState,
    sessionId: string,
    method: string,
    params: CdpPayload,
  ): Promise<CdpPayload> {
    const entry = state.sessions.get(sessionId);
    if (!entry) throw new CdpProtocolError(-32000, 'Session not found');
    if (entry.tab.isDestroyed()) throw new CdpProtocolError(-32000, 'Target closed');
    if (method === 'Target.getTargetInfo' && !params.targetId && !entry.childSessionId) {
      return { targetInfo: targetInfoOf(entry.tab, true) };
    }
    return this.screencasts.send(entry.tab, entry, method, params, entry.childSessionId);
  }

  /** A flat session ended: its screencast ends with it. */
  private endScreencast(binding: ClientSessionBinding): void {
    if (!binding.childSessionId) this.screencasts.of(binding.tab).remove(binding);
  }

  private async dispatchBrowserCommand(
    ws: WebSocket,
    method: string,
    params: CdpPayload,
    sessionId?: string,
  ): Promise<CdpPayload> {
    const handler = this.browserHandlers.get(method);
    if (!handler) {
      this.onUnknownMethod?.(method);
      throw new CdpProtocolError(
        -32601,
        `Method '${method}' is not supported by the desktop relay`,
      );
    }
    return handler(ws, params, sessionId);
  }

  private buildBrowserHandlers(): Map<string, BrowserMethodHandler> {
    return new Map<string, BrowserMethodHandler>([
      ['Browser.getVersion', () => ({ ...this.adapter.getVersion() })],

      [
        'Browser.close',
        () => {
          throw new CdpProtocolError(-32000, 'Closing the desktop app via CDP is not permitted');
        },
      ],

      [
        'Browser.setDownloadBehavior',
        (ws, params) => {
          const adapter = this.scoped(ws);
          const parsed = downloadBehaviorParamsSchema.safeParse(params);
          const state = this.browserClients.get(ws);
          if (state) state.downloadEvents = parsed.success && parsed.data.eventsEnabled === true;
          if (adapter.setDownloadBehavior) {
            const behavior = parsed.success ? (parsed.data.behavior ?? 'default') : 'default';
            const downloadPath = parsed.success ? parsed.data.downloadPath : undefined;
            adapter.setDownloadBehavior(behavior, downloadPath);
          }
          return {};
        },
      ],

      [
        'Browser.cancelDownload',
        (ws, params) => {
          const parsed = cancelDownloadParamsSchema.safeParse(params);
          if (!parsed.success) throw new CdpProtocolError(-32602, 'guid is required');
          if (!this.scoped(ws).cancelDownload?.(parsed.data.guid)) {
            throw new CdpProtocolError(-32000, 'No download item found for the given GUID');
          }
          return {};
        },
      ],

      ['Browser.grantPermissions', () => ({})],
      ['Browser.resetPermissions', () => ({})],
      ['Browser.setPermission', () => ({})],
      ['Target.setRemoteLocations', () => ({})],

      [
        'Target.attachToBrowserTarget',
        (ws) => {
          const state = this.browserClients.get(ws)!;
          const sid = randomUUID().replace(/-/g, '').toUpperCase();
          state.browserSessions.add(sid);
          return { sessionId: sid };
        },
      ],

      [
        'Target.setDiscoverTargets',
        (ws, params) => {
          const state = this.browserClients.get(ws)!;
          state.discover = Boolean(params.discover);
          if (state.discover) {
            for (const tab of state.adapter.listTabs()) {
              this.sendJson(ws, {
                method: 'Target.targetCreated',
                params: { targetInfo: targetInfoOf(tab, false) },
              });
            }
          }
          return {};
        },
      ],

      [
        'Target.setAutoAttach',
        (ws, params, sessionId) => {
          const state = this.browserClients.get(ws)!;
          state.autoAttach = Boolean(params.autoAttach);
          state.autoAttachSessionId = sessionId;
          if (state.autoAttach) {
            for (const tab of state.adapter.listTabs()) {
              this.attachClientToTab(ws, state, tab, false, sessionId);
            }
          }
          return {};
        },
      ],

      [
        'Target.getTargets',
        (ws) => ({
          targetInfos: this.scoped(ws)
            .listTabs()
            .filter((tab) => !tab.isDestroyed())
            .map((tab) => targetInfoOf(tab, false)),
        }),
      ],

      [
        'Target.createTarget',
        async (ws, params) => {
          const parsed = createTargetParamsSchema.safeParse(params);
          const url = parsed.success && parsed.data.url ? parsed.data.url : 'about:blank';
          const contextId = normalizeContextId(
            parsed.success ? parsed.data.browserContextId : undefined,
          );
          const tab = await this.scoped(ws).createTab(url, contextId);
          this.announceTab(tab);
          return { targetId: tab.targetId };
        },
      ],

      [
        'Target.closeTarget',
        (ws, params) => {
          const parsed = targetIdParamsSchema.safeParse(params);
          const targetId = parsed.success ? (parsed.data.targetId ?? '') : '';
          const adapter = this.scoped(ws);
          const tab = adapter.getTab(targetId);
          const success = adapter.closeTab(targetId);
          if (success && tab) this.notifyTabDestroyed(targetId, tab.profileKey);
          return { success };
        },
      ],

      [
        'Target.attachToTarget',
        (ws, params, sessionId) => {
          const state = this.browserClients.get(ws)!;
          const parsed = targetIdParamsSchema.safeParse(params);
          const targetId = parsed.success ? (parsed.data.targetId ?? '') : '';
          const tab = state.adapter.getTab(targetId);
          if (!tab || tab.isDestroyed()) {
            throw new CdpProtocolError(-32000, 'No target with given id found');
          }
          const attachedSid = this.attachClientToTab(ws, state, tab, false, sessionId);
          return { sessionId: attachedSid };
        },
      ],

      [
        'Target.detachFromTarget',
        (ws, params) => {
          const state = this.browserClients.get(ws)!;
          const parsed = sessionIdParamsSchema.safeParse(params);
          if (parsed.success && parsed.data.sessionId) {
            const binding = state.sessions.get(parsed.data.sessionId);
            if (binding) this.endScreencast(binding);
            state.sessions.delete(parsed.data.sessionId);
            state.browserSessions.delete(parsed.data.sessionId);
          }
          return {};
        },
      ],

      [
        'Target.getTargetInfo',
        (ws, params) => {
          const parsed = targetIdParamsSchema.safeParse(params);
          const targetId = parsed.success ? parsed.data.targetId : undefined;
          if (!targetId) {
            return {
              targetInfo: {
                targetId: 'browser',
                type: 'browser',
                title: '',
                url: '',
                attached: true,
                canAccessOpener: false,
              },
            };
          }
          const tab = this.scoped(ws).getTab(targetId);
          if (!tab || tab.isDestroyed()) {
            throw new CdpProtocolError(-32000, 'No target with given id found');
          }
          return { targetInfo: targetInfoOf(tab, true) };
        },
      ],

      [
        'Target.activateTarget',
        (ws, params) => {
          const parsed = targetIdParamsSchema.safeParse(params);
          if (parsed.success && parsed.data.targetId) {
            this.scoped(ws).activateTab(parsed.data.targetId);
          }
          return {};
        },
      ],

      [
        'Target.createBrowserContext',
        (ws) => ({
          browserContextId: this.scoped(ws).createBrowserContext(),
        }),
      ],

      [
        'Target.disposeBrowserContext',
        async (ws, params) => {
          const parsed = contextIdParamsSchema.safeParse(params);
          if (parsed.success && parsed.data.browserContextId) {
            await this.scoped(ws).disposeBrowserContext(parsed.data.browserContextId);
          }
          return {};
        },
      ],

      [
        'Target.getBrowserContexts',
        (ws) => ({
          browserContextIds: this.scoped(ws).listBrowserContextIds(),
          defaultBrowserContextId: DEFAULT_BROWSER_CONTEXT_ID,
        }),
      ],

      [
        'Storage.getCookies',
        async (ws, params) => {
          const session = this.contextSession(ws, params);
          const cookies = session ? await session.cookies.get({}) : [];
          return { cookies: cookies.map(toCdpCookie) };
        },
      ],

      [
        'Storage.setCookies',
        async (ws, params) => {
          const parsed = setCookiesParamsSchema.safeParse(params);
          const session = this.scoped(ws).getSessionForContext(
            normalizeContextId(parsed.success ? parsed.data.browserContextId : undefined),
          );
          const list: CdpCookieParam[] = parsed.success ? (parsed.data.cookies ?? []) : [];
          if (session) {
            for (const cookie of list) {
              await session.cookies.set(fromCdpCookie(cookie));
            }
          }
          return {};
        },
      ],

      [
        'Storage.clearCookies',
        async (ws, params) => {
          const session = this.contextSession(ws, params);
          if (session) {
            const existing = await session.cookies.get({});
            for (const c of existing) {
              const scheme = c.secure ? 'https' : 'http';
              const host = (c.domain ?? '').replace(/^\./, '');
              await session.cookies.remove(`${scheme}://${host}${c.path ?? '/'}`, c.name);
            }
          }
          return {};
        },
      ],
    ]);
  }
}

class CdpProtocolError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}
