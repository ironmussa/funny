// Phase 0 spike: one window (the "host", standing in for funny's UI) with
// browser tabs as native WebContentsViews placed in a rectangle of it, and a
// CDP relay that lets an out-of-process Playwright drive ONLY those tabs.
//
// The relay emulates a Chromium browser endpoint over webContents.debugger:
// Browser.* and Target.* at the browser level are answered here, page-level
// traffic is forwarded to the tab's debugger (flat sessions). The host window
// is never a target: it cannot be listed, attached to or closed.

import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';

import { app, BrowserWindow, session, WebContentsView } from 'electron';
import { WebSocketServer } from 'ws';

const TOKEN = randomBytes(24).toString('hex');
const HEADER_HEIGHT = 48;

/** @type {BrowserWindow} */
let win;
/** tabs by CDP targetId */
const tabs = new Map();
/** browser contexts we created (ephemeral), by id → partition */
const contexts = new Map();
const unknownMethods = new Set();
/** Playwright needs a browserContextId on every target, the default context included. */
const DEFAULT_CONTEXT_ID = 'DEFAULT0000000000000000000000000';

function hostHtml() {
  return `data:text/html,${encodeURIComponent(`<!doctype html><html><body style="margin:0;font:14px system-ui;background:#1e1e1e;color:#ddd">
  <div style="height:${HEADER_HEIGHT}px;display:flex;align-items:center;padding:0 12px;background:#2b2b2b">funny host (spike) — the area below is a native WebContentsView</div>
  <script>window.HOST_SECRET = 'the host window must never be reachable through the relay';</script>
  </body></html>`)}`;
}

function layout() {
  const [w, h] = win.getContentSize();
  for (const tab of tabs.values()) {
    const active = tab === activeTab();
    if (process.env.SPIKE_HIDE === 'hidden') {
      tab.view.setBounds({ x: 0, y: HEADER_HEIGHT, width: w, height: h - HEADER_HEIGHT });
      tab.view.setVisible(active);
    } else {
      // Same size, outside the window: it keeps rendering, the user does not see it.
      tab.view.setBounds({
        x: active ? 0 : -w - 100,
        y: HEADER_HEIGHT,
        width: w,
        height: h - HEADER_HEIGHT,
      });
      tab.view.setVisible(true);
    }
  }
}

let activeTargetId = null;
const activeTab = () => tabs.get(activeTargetId);

async function createTab(url = 'about:blank', browserContextId) {
  browserContextId = browserContextId === DEFAULT_CONTEXT_ID ? undefined : browserContextId;
  const partition = browserContextId ? contexts.get(browserContextId) : 'persist:spike-browser';
  if (!partition) throw new Error(`unknown browserContextId ${browserContextId}`);
  const view = new WebContentsView({
    webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  win.contentView.addChildView(view);
  const wc = view.webContents;
  wc.debugger.attach('1.3');
  // A hidden view paints nothing, so a screenshot of a background tab would wait for a
  // frame forever. Background tabs stay "visible", moved outside the window (layout()).
  wc.setBackgroundThrottling(false);
  const { targetInfo } = await wc.debugger.sendCommand('Target.getTargetInfo');
  const tab = { view, wc, targetId: targetInfo.targetId, browserContextId };
  tabs.set(tab.targetId, tab);
  activeTargetId = tab.targetId;
  wc.setWindowOpenHandler(({ url: popupUrl }) => {
    // A popup becomes another tab of the same context instead of a native window.
    createTab(popupUrl, browserContextId).then((t) => relay.announce(t));
    return { action: 'deny' };
  });
  wc.on('destroyed', () => {
    tabs.delete(tab.targetId);
    if (activeTargetId === tab.targetId) activeTargetId = [...tabs.keys()].at(-1) ?? null;
    if (!win.isDestroyed()) layout();
    relay.targetGone(tab);
  });
  layout();
  // A view that never navigated has no renderer: page commands would queue forever.
  await wc.loadURL(url || 'about:blank').catch(() => {});
  return tab;
}

function closeTab(tab) {
  win.contentView.removeChildView(tab.view);
  tab.wc.close();
}

function targetInfoOf(tab) {
  return {
    targetId: tab.targetId,
    type: 'page',
    title: tab.wc.getTitle(),
    url: tab.wc.getURL() || 'about:blank',
    attached: true,
    canAccessOpener: false,
    browserContextId: tab.browserContextId ?? DEFAULT_CONTEXT_ID,
  };
}

function sessionOf(browserContextId) {
  if (!browserContextId || browserContextId === DEFAULT_CONTEXT_ID)
    return session.fromPartition('persist:spike-browser');
  const partition = contexts.get(browserContextId);
  if (!partition) throw new Error(`unknown browserContextId ${browserContextId}`);
  return session.fromPartition(partition);
}

const SAME_SITE_TO_CDP = { strict: 'Strict', lax: 'Lax', no_restriction: 'None' };
const SAME_SITE_FROM_CDP = { Strict: 'strict', Lax: 'lax', None: 'no_restriction' };
function toCdpCookie(c) {
  const cookie = {
    name: c.name,
    value: c.value,
    domain: c.domain ?? '',
    path: c.path ?? '/',
    expires: c.expirationDate ?? -1,
    size: c.name.length + c.value.length,
    httpOnly: !!c.httpOnly,
    secure: !!c.secure,
    session: !!c.session,
  };
  if (SAME_SITE_TO_CDP[c.sameSite]) cookie.sameSite = SAME_SITE_TO_CDP[c.sameSite];
  return cookie;
}
function fromCdpCookie(c) {
  const scheme = c.secure ? 'https' : 'http';
  const host = (c.domain ?? '').replace(/^\./, '');
  const cookie = {
    url: c.url ?? `${scheme}://${host}${c.path ?? '/'}`,
    name: c.name,
    value: c.value,
    secure: c.secure,
    httpOnly: c.httpOnly,
  };
  if (!c.url) {
    cookie.domain = c.domain;
    cookie.path = c.path;
  }
  if (c.expires && c.expires > 0) cookie.expirationDate = c.expires;
  if (SAME_SITE_FROM_CDP[c.sameSite]) cookie.sameSite = SAME_SITE_FROM_CDP[c.sameSite];
  return cookie;
}

// ── relay ────────────────────────────────────────────────────────────────────

const relay = {
  /** @type {Set<import('ws').WebSocket>} */
  clients: new Set(),
  /** per client: sessionId → { tab, childSessionId? } */
  sessions: new WeakMap(),
  autoAttach: new WeakMap(),
  discover: new WeakMap(),

  send(ws, msg) {
    if (process.env.SPIKE_TRACE) console.error('<-', JSON.stringify(msg).slice(0, 220));
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  },

  attach(ws, tab, waitingForDebugger = false, parentSessionId = undefined) {
    const sessionId = randomUUID().replace(/-/g, '').toUpperCase();
    this.sessions.get(ws).set(sessionId, { tab });
    const msg = {
      method: 'Target.attachedToTarget',
      params: { sessionId, targetInfo: targetInfoOf(tab), waitingForDebugger },
    };
    if (parentSessionId) msg.sessionId = parentSessionId;
    this.send(ws, msg);
    return sessionId;
  },

  announce(tab) {
    for (const ws of this.clients) {
      if (this.discover.get(ws))
        this.send(ws, {
          method: 'Target.targetCreated',
          params: { targetInfo: targetInfoOf(tab) },
        });
      if (this.autoAttach.get(ws)) this.attach(ws, tab);
    }
  },

  targetGone(tab) {
    for (const ws of this.clients) {
      const sessions = this.sessions.get(ws);
      for (const [sessionId, s] of sessions) {
        if (s.tab !== tab) continue;
        sessions.delete(sessionId);
        if (!s.childSessionId)
          this.send(ws, {
            method: 'Target.detachedFromTarget',
            params: { sessionId, targetId: tab.targetId },
          });
      }
      if (this.discover.get(ws))
        this.send(ws, { method: 'Target.targetDestroyed', params: { targetId: tab.targetId } });
    }
  },

  /** Browser-level commands (no sessionId). */
  async browserCommand(ws, method, params, callerSessionId = undefined) {
    switch (method) {
      case 'Browser.getVersion':
        return {
          protocolVersion: '1.3',
          product: `Chrome/${process.versions.chrome}`,
          revision: '',
          userAgent: session.fromPartition('persist:spike-browser').getUserAgent(),
          jsVersion: process.versions.v8,
        };
      case 'Target.setAutoAttach':
        this.autoAttach.set(ws, !!params.autoAttach);
        if (params.autoAttach) for (const tab of tabs.values()) this.attach(ws, tab);
        return {};
      case 'Target.setDiscoverTargets':
        this.discover.set(ws, !!params.discover);
        if (params.discover)
          for (const tab of tabs.values())
            this.send(ws, {
              method: 'Target.targetCreated',
              params: { targetInfo: targetInfoOf(tab) },
            });
        return {};
      case 'Target.getTargets':
        return { targetInfos: [...tabs.values()].map(targetInfoOf) };
      case 'Target.getTargetInfo': {
        if (!params.targetId)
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
        const tab = tabs.get(params.targetId);
        if (!tab) throw new Error('No target with given id found');
        return { targetInfo: targetInfoOf(tab) };
      }
      case 'Target.attachToTarget': {
        const tab = tabs.get(params.targetId);
        if (!tab) throw new Error('No target with given id found');
        return { sessionId: this.attach(ws, tab, false, callerSessionId) };
      }
      case 'Target.createTarget': {
        const tab = await createTab(params.url, params.browserContextId);
        this.announce(tab);
        return { targetId: tab.targetId };
      }
      case 'Target.closeTarget': {
        const tab = tabs.get(params.targetId);
        if (!tab) throw new Error('No target with given id found');
        closeTab(tab);
        return { success: true };
      }
      case 'Target.activateTarget': {
        if (!tabs.has(params.targetId)) throw new Error('No target with given id found');
        activeTargetId = params.targetId;
        layout();
        return {};
      }
      case 'Target.attachToBrowserTarget': {
        const sessionId = randomUUID().replace(/-/g, '').toUpperCase();
        this.sessions.get(ws).set(sessionId, { browser: true });
        return { sessionId };
      }
      case 'Storage.getCookies':
        return {
          cookies: (await sessionOf(params.browserContextId).cookies.get({})).map(toCdpCookie),
        };
      case 'Storage.setCookies':
        for (const c of params.cookies)
          await sessionOf(params.browserContextId).cookies.set(fromCdpCookie(c));
        return {};
      case 'Storage.clearCookies':
        await sessionOf(params.browserContextId).clearStorageData({ storages: ['cookies'] });
        return {};
      case 'Target.getBrowserContexts':
        return { browserContextIds: [...contexts.keys()] };
      case 'Target.createBrowserContext': {
        const id = randomUUID().replace(/-/g, '').toUpperCase();
        contexts.set(id, `spike-ephemeral-${id}`); // no "persist:" → in-memory session
        return { browserContextId: id };
      }
      case 'Target.disposeBrowserContext': {
        for (const tab of [...tabs.values()])
          if (tab.browserContextId === params.browserContextId) closeTab(tab);
        await session.fromPartition(contexts.get(params.browserContextId) ?? '').clearStorageData();
        contexts.delete(params.browserContextId);
        return {};
      }
      case 'Browser.setDownloadBehavior':
      case 'Browser.grantPermissions':
      case 'Browser.resetPermissions':
      case 'Browser.setPermission':
      case 'Target.setRemoteLocations':
        return {};
      case 'Browser.close':
        throw new Error('Browser.close is not allowed through the relay');
      default:
        unknownMethods.add(method);
        console.log(`UNKNOWN_METHOD=${method}`);
        throw new Error(`'${method}' wasn't found`);
    }
  },

  async pageCommand(ws, sessionId, method, params) {
    const s = this.sessions.get(ws).get(sessionId);
    if (s?.browser) return this.browserCommand(ws, method, params ?? {}, sessionId);
    if (!s) throw new Error(`No session with given id ${sessionId}`);
    // Child sessions (OOPIFs, workers) are real debugger sessions of the tab.
    return s.tab.wc.debugger.sendCommand(method, params ?? {}, s.childSessionId);
  },

  onDebuggerMessage(tab, method, params, childSessionId) {
    for (const ws of this.clients) {
      const sessions = this.sessions.get(ws);
      let targetSession;
      if (childSessionId) targetSession = childSessionId;
      else {
        for (const [id, s] of sessions) if (s.tab === tab && !s.childSessionId) targetSession = id;
      }
      if (!targetSession) continue;
      if (method === 'Target.attachedToTarget')
        sessions.set(params.sessionId, { tab, childSessionId: params.sessionId });
      if (method === 'Target.detachedFromTarget') sessions.delete(params.sessionId);
      this.send(ws, { method, params, sessionId: targetSession });
    }
  },
};

function startRelay() {
  const http = createServer((req, res) => {
    // Playwright's connectOverCDP(http://…) reads /json/version/ first.
    if (req.url?.startsWith(`/${TOKEN}/json/version`)) {
      const { port } = http.address();
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          webSocketDebuggerUrl: `ws://127.0.0.1:${port}/${TOKEN}/devtools/browser`,
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  const wss = new WebSocketServer({ noServer: true });
  http.on('upgrade', (req, socket, head) => {
    if (req.url !== `/${TOKEN}/devtools/browser`) {
      socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      relay.clients.add(ws);
      relay.sessions.set(ws, new Map());
      ws.on('close', () => relay.clients.delete(ws));
      ws.on('message', async (data) => {
        const { id, method, params, sessionId } = JSON.parse(String(data));
        if (process.env.SPIKE_TRACE)
          console.error(
            '->',
            id,
            sessionId ?? '',
            method,
            JSON.stringify(params ?? {}).slice(0, 160),
          );
        try {
          const result = sessionId
            ? await relay.pageCommand(ws, sessionId, method, params)
            : await relay.browserCommand(ws, method, params ?? {});
          relay.send(ws, { id, sessionId, result: result ?? {} });
        } catch (e) {
          relay.send(ws, {
            id,
            sessionId,
            error: { code: -32000, message: e?.message ?? String(e) },
          });
        }
      });
    });
  });
  http.listen(0, '127.0.0.1', () => {
    const { port } = http.address();
    console.log(`RELAY_ENDPOINT=http://127.0.0.1:${port}/${TOKEN}`);
    console.log(`HOST_WINDOW_TARGET_ID=${hostTargetId}`);
  });
}

app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

let hostTargetId;
process.on('SIGTERM', () => {
  console.log(`UNKNOWN_METHODS=${JSON.stringify([...unknownMethods])}`);
  app.quit();
});

app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1200, height: 800, title: 'funny electron spike' });
  win.on('resize', layout);
  await win.loadURL(hostHtml());
  // Only for the isolation check: the host's own target id, which must be refused.
  win.webContents.debugger.attach('1.3');
  hostTargetId = (await win.webContents.debugger.sendCommand('Target.getTargetInfo')).targetInfo
    .targetId;
  win.webContents.debugger.detach();

  // Every tab's debugger messages go through the relay.
  app.on('web-contents-created', (_e, wc) => {
    wc.debugger.on('message', (_ev, method, params, childSessionId) => {
      const tab = [...tabs.values()].find((t) => t.wc === wc);
      if (tab) relay.onDebuggerMessage(tab, method, params, childSessionId);
    });
  });
  await createTab('about:blank');
  startRelay();
});
