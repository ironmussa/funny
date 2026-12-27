import { EventEmitter } from 'events';

import { sleep as effectSleep } from '@funny/shared/async';
import CDP from 'chrome-remote-interface';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { FrameScripts } from './frame-scripts.js';
import { NetworkActivity } from './network-activity.js';

/**
 * A page value returned by value (`Runtime.evaluate` with `returnByValue`):
 * CDP sends it as JSON, and `undefined` for `undefined` and unserializable numbers.
 */
export type EvaluatedValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | EvaluatedValue[]
  | { [key: string]: EvaluatedValue };

export interface ScreencastFrame {
  data: string; // base64 JPEG
  timestamp: number;
  sessionId: number;
}

export interface ChromeSessionOptions {
  host?: string;
  port?: number;
  format?: 'jpeg' | 'png';
  quality?: number;
  maxWidth?: number;
  maxHeight?: number;
  everyNthFrame?: number;
  /**
   * Maximum frames per second to acknowledge to Chrome's CDP screencast.
   * When omitted or non-positive, frames are acknowledged immediately.
   */
  maxFps?: number;
  /**
   * CDP target id of the page to attach to. When omitted, the first page
   * target is used. Several sessions (and Playwright) can attach to the same
   * browser at once, so callers that manage multiple tabs pass this.
   */
  targetId?: string;
  /**
   * Direct page WebSocket CDP URL (e.g. token-protected Electron desktop
   * relay `/<token>/devtools/page/<targetId>`). When set, skips `/json/list`
   * discovery and connects straight to that target.
   */
  targetUrl?: string;
  /**
   * The browser UI around the page, measured by an earlier client of the same
   * session. A re-attach must not measure again: the page may already be
   * emulated by another client then (agent-browser re-applies its viewport
   * when its daemon switches tabs), which skews the measure.
   */
  windowInsets?: WindowInsets;
}

export interface WindowInsets {
  width: number;
  height: number;
}

/** The desktop relay's own page command (`packages/desktop/src/relay/cdp-relay.ts`). */
const TAB_AUDIO_METHOD = 'Funny.setAudioMuted';

export class ChromeSession extends EventEmitter {
  private client: CDP.Client | null = null;
  private options: Required<
    Omit<ChromeSessionOptions, 'targetId' | 'targetUrl' | 'windowInsets' | 'maxFps'>
  > & {
    targetId?: string;
    targetUrl?: string;
    maxFps?: number;
  };
  private frameCount = 0;
  private connected = false;
  private lastFrameAt = 0;
  private ackAbort = new AbortController();
  /** Screencast restarts, one at a time: two overlapping ones fail with "Screencast is already active". */
  private screencastChange: Promise<unknown> = Promise.resolve();
  /** Browser UI around the page (tab strip, toolbar), measured before any emulation. */
  private windowInsets: WindowInsets | null = null;
  private readonly networkActivity = new NetworkActivity();
  private frameScripts: FrameScripts | null = null;

  constructor(options: ChromeSessionOptions = {}) {
    super();
    this.options = {
      host: options.host ?? 'localhost',
      port: options.port ?? 9222,
      format: options.format ?? 'jpeg',
      quality: options.quality ?? 80,
      maxWidth: options.maxWidth ?? 1280,
      maxHeight: options.maxHeight ?? 720,
      everyNthFrame: options.everyNthFrame ?? 1,
      maxFps: options.maxFps,
      targetId: options.targetId,
      targetUrl: options.targetUrl,
    };
    this.windowInsets = options.windowInsets ?? null;
  }

  /** The browser UI around the page, once measured (for the session's next client). */
  get measuredWindowInsets(): WindowInsets | null {
    return this.windowInsets;
  }

  /** How long the page has had no request in flight, in ms (0 while one is). */
  networkQuietMs(): number {
    return this.networkActivity.quietMs();
  }

  async connect(): Promise<void> {
    const { host, port, targetUrl } = this.options;
    if (targetUrl) {
      this.emit('log', `Connecting to Chrome target directly...`);
      this.client = await CDP({ target: targetUrl, local: true });
    } else {
      this.emit('log', `Connecting to Chrome at ${host}:${port}...`);

      // Attach to a page-level target (the requested one, else the first page)
      // so screencast and input are scoped to that tab. Chrome accepts several
      // CDP clients per target and per browser, so this coexists with
      // Playwright's `connectOverCDP` on the same browser and page.
      const targets: CDP.Target[] = await CDP.List({ host, port });
      const { targetId } = this.options;
      const pageTarget = targetId
        ? targets.find((t) => t.id === targetId)
        : targets.find((t) => t.type === 'page');
      if (targetId && !pageTarget) throw new Error(`Target ${targetId} not found`);

      if (pageTarget?.webSocketDebuggerUrl) {
        this.emit('log', `Using page target: ${pageTarget.id}`);
        this.client = await CDP({ target: pageTarget.webSocketDebuggerUrl });
      } else {
        this.emit('log', 'No page target found, connecting at browser level...');
        this.client = await CDP({ host, port });
      }
    }

    const { Page } = this.client;

    await Page.enable();
    this.connected = true;
    this.lastFrameAt = 0;
    this.ackAbort = new AbortController();
    this.emit('log', 'Connected. Starting screencast...');

    Page.screencastFrame(async ({ data, metadata, sessionId }) => {
      this.frameCount++;
      const frame: ScreencastFrame = {
        data,
        timestamp: metadata.timestamp ?? Date.now() / 1000,
        sessionId,
      };
      this.emit('frame', frame);

      // Pace CDP acks so Chrome does not encode excess frames during animations
      // or video playback. Isolated repaints after idle ack with zero delay.
      const maxFps = this.options.maxFps;
      if (maxFps && maxFps > 0) {
        const minIntervalMs = Math.floor(1000 / maxFps);
        const remainingMs = this.lastFrameAt + minIntervalMs - Date.now();
        if (remainingMs > 0 && this.connected) {
          await effectSleep(remainingMs, this.ackAbort.signal).catch(() => {});
        }
        this.lastFrameAt = Date.now();
      }

      if (!this.connected) return;
      // Acknowledge frame so Chrome keeps sending
      await Page.screencastFrameAck({ sessionId }).catch(() => {});
    });
    // The listener is in place before the screencast starts, so its first
    // frames are received (and acknowledged) even on a slow start.
    await Page.startScreencast({
      format: this.options.format,
      quality: this.options.quality,
      maxWidth: this.options.maxWidth,
      maxHeight: this.options.maxHeight,
      everyNthFrame: this.options.everyNthFrame,
    });

    this.client.on('disconnect', () => {
      this.connected = false;
      this.ackAbort.abort();
      this.emit('log', 'Disconnected from Chrome.');
      this.emit('disconnect');
    });

    // Emit page events for debugging
    Page.loadEventFired(() => this.emit('pageLoad'));
    Page.navigatedWithinDocument(({ url }) => this.emit('navigate', url));
    // A new document in the main frame (what Playwright's `framenavigated` on
    // the main frame reported): hosts without Playwright follow navigation here.
    Page.frameNavigated(({ frame }) => {
      if (frame.parentId) return;
      this.networkActivity.documentChanged(frame.loaderId);
      this.emit('mainFrameNavigated', frame.url);
    });
    Page.javascriptDialogOpening(({ type, message, defaultPrompt }) =>
      this.emit('dialog', { type, message, defaultPrompt: defaultPrompt ?? '' }),
    );
    Page.javascriptDialogClosed(() => this.emit('dialogClosed'));

    // Enable console, network, and error capture
    await this.enableDebugDomains();

    this.emit('connected');
  }

  /**
   * Change the screencast's frame size, JPEG quality or frame rate. CDP takes
   * these only at `startScreencast`, so a change restarts the screencast; the
   * frame listener registered at `connect` keeps receiving. Before `connect`,
   * the new settings only replace the ones `connect` starts with.
   */
  setScreencast(
    settings: Pick<
      ChromeSessionOptions,
      'quality' | 'maxWidth' | 'maxHeight' | 'everyNthFrame' | 'maxFps'
    >,
  ): ResultAsync<void, Error> {
    this.options = { ...this.options, ...settings };
    this.lastFrameAt = 0;
    const client = this.client;
    if (!client || !this.connected) return okAsync(undefined);
    const { format, quality, maxWidth, maxHeight, everyNthFrame } = this.options;
    const change = this.screencastChange.then(async () => {
      await client.Page.stopScreencast();
      await client.Page.startScreencast({ format, quality, maxWidth, maxHeight, everyNthFrame });
    });
    this.screencastChange = change.catch(() => {});
    return ResultAsync.fromPromise(change, (cause) =>
      cause instanceof Error ? cause : new Error(String(cause)),
    );
  }

  async navigate(url: string): Promise<void> {
    if (!this.client) throw new Error('Not connected');
    await this.client.Page.navigate({ url });
    this.emit('log', `Navigated to ${url}`);
  }

  /**
   * Walk the navigation history by `offset` entries (negative = back,
   * positive = forward). Returns `false` when there is no entry at that
   * offset (e.g. trying to go back from the first entry).
   *
   * Uses CDP `Page.getNavigationHistory` + `Page.navigateToHistoryEntry`
   * instead of `Runtime.evaluate('history.back()')` because pages can shadow
   * `window.history` and SPAs sometimes intercept the popstate event without
   * actually navigating, leaving the user stuck.
   */
  async goHistory(offset: number): Promise<boolean> {
    if (!this.client) throw new Error('Not connected');
    const { currentIndex, entries } = await this.client.Page.getNavigationHistory();
    const target = currentIndex + offset;
    if (target < 0 || target >= entries.length) return false;
    await this.client.Page.navigateToHistoryEntry({ entryId: entries[target].id });
    return true;
  }

  async reload(): Promise<void> {
    if (!this.client) throw new Error('Not connected');
    await this.client.Page.reload({});
  }

  /**
   * Force the page-level viewport to a fixed size via
   * `Emulation.setDeviceMetricsOverride`. Without this the viewport is
   * derived from the OS window size minus any browser chrome (window borders,
   * scrollbars, etc.), so screencast frames don't exactly match the
   * `maxWidth × maxHeight` the client uses for coordinate translation — and
   * clicks land off-target.
   *
   * Call this BEFORE `navigate()` so the initial page load already lays out
   * against the intended viewport.
   */
  async setViewport(width: number, height: number, deviceScaleFactor = 1): Promise<void> {
    if (!this.client) throw new Error('Not connected');
    await this.measureWindowInsets();
    await this.client.Emulation.setDeviceMetricsOverride({
      width,
      height,
      deviceScaleFactor,
      mobile: false,
    });
    await this.fitWindow(width, height);
    this.emit('log', `Viewport set to ${width}x${height}@${deviceScaleFactor}x`);
  }

  /**
   * The screencast captures the window's content area, not the emulated
   * viewport: a 1920×1080 window shows a 1920×937 page under headless
   * Chrome's UI, so frames came out shorter than the viewport and the panel
   * stretched them (clicks landed below the pointer). Measure the UI around
   * the page once, while the page is not emulated yet.
   */
  private async measureWindowInsets(): Promise<void> {
    if (this.windowInsets || !this.client) return;
    try {
      const { bounds } = await this.client.Browser.getWindowForTarget({});
      // SAFETY: the expression evaluates to two numbers in the page; the
      // Array.isArray check below returns early on anything else.
      const inner = (await this.execute('[innerWidth, innerHeight]')) as [number, number];
      if (!bounds.width || !bounds.height || !Array.isArray(inner)) return;
      this.windowInsets = {
        width: Math.max(0, bounds.width - inner[0]),
        height: Math.max(0, bounds.height - inner[1]),
      };
    } catch {
      // Best effort: without the Browser domain the window stays as launched.
    }
  }

  /** Size the window so its content area is exactly the viewport. Best effort. */
  private async fitWindow(width: number, height: number): Promise<void> {
    if (!this.windowInsets || !this.client) return;
    try {
      const { windowId } = await this.client.Browser.getWindowForTarget({});
      await this.client.Browser.setWindowBounds({
        windowId,
        bounds: {
          width: width + this.windowInsets.width,
          height: height + this.windowInsets.height,
          windowState: 'normal',
        },
      });
    } catch {
      // Best effort, as above.
    }
  }

  async execute(expression: string): Promise<EvaluatedValue> {
    if (!this.client) throw new Error('Not connected');
    const result = await this.client.Runtime.evaluate({
      expression,
      returnByValue: true,
    });
    return result.result.value;
  }

  /** Viewport screenshot as base64 (PNG by default; JPEG for frame-sized captures). */
  async screenshot(format: 'png' | 'jpeg' = 'png', quality?: number): Promise<string> {
    if (!this.client) throw new Error('Not connected');
    const { data } = await this.client.Page.captureScreenshot({
      format,
      quality: format === 'jpeg' && quality ? quality : undefined,
    });
    return data;
  }

  // ── Input events ────────────────────────────────────────────────────────────

  /** Run `source` in every new document of the page, before its own scripts; answers its id. */
  async addInitScript(source: string): Promise<string> {
    if (!this.client || !this.connected) throw new Error('Not connected');
    const { identifier } = await this.client.Page.addScriptToEvaluateOnNewDocument({ source });
    return identifier;
  }

  /** Stop running a script `addInitScript` added. */
  async removeInitScript(identifier: string): Promise<void> {
    if (!this.client || !this.connected) return;
    await this.client.Page.removeScriptToEvaluateOnNewDocument({ identifier });
  }

  /**
   * Run `source` in every cross-origin frame, now and later; replaces the
   * previous one. Not for a tab of the desktop relay: it does not pass on the
   * events of nested frames, which would then wait at their start for good.
   */
  setFrameScript(source: string): ResultAsync<void, Error> {
    const client = this.client;
    if (!client || !this.connected) return errAsync(new Error('Not connected'));
    this.frameScripts ??= new FrameScripts(client);
    return this.frameScripts.set(source);
  }

  /**
   * Mute the whole tab with funny's desktop relay (`TAB_AUDIO_METHOD`). False
   * when the browser has no such command: Chrome itself, or an older desktop app.
   */
  async setTabMuted(muted: boolean): Promise<boolean> {
    if (!this.client || !this.connected) return false;
    // SAFETY: `send` takes any method name at run time; the library's types list
    // only the protocol's own commands, and the relay's answer is not read.
    const relay = this.client as CDP.Client & {
      send(method: typeof TAB_AUDIO_METHOD, params: { muted: boolean }): Promise<void>;
    };
    return relay.send(TAB_AUDIO_METHOD, { muted }).then(
      () => true,
      () => false,
    );
  }

  /** Answer the page's open `alert` / `confirm` / `prompt` / `beforeunload` dialog. */
  async handleDialog(accept: boolean, promptText?: string): Promise<void> {
    if (!this.client || !this.connected) throw new Error('Not connected');
    if (promptText === undefined) {
      await this.client.Page.handleJavaScriptDialog({ accept });
      return;
    }
    await this.client.Page.handleJavaScriptDialog({ accept, promptText });
  }

  async dispatchMouseEvent(params: {
    type: 'mouseMoved' | 'mousePressed' | 'mouseReleased' | 'mouseWheel';
    x: number;
    y: number;
    button?: 'none' | 'left' | 'middle' | 'right';
    clickCount?: number;
    deltaX?: number;
    deltaY?: number;
    modifiers?: number;
    buttons?: number;
  }): Promise<void> {
    if (!this.client) return;
    await this.client.Input.dispatchMouseEvent({
      button: 'none',
      clickCount: 0,
      deltaX: 0,
      deltaY: 0,
      modifiers: 0,
      ...params,
    }).catch(() => {});
  }

  async dispatchKeyEvent(params: {
    type: 'keyDown' | 'rawKeyDown' | 'keyUp' | 'char';
    key: string;
    code: string;
    text?: string;
    unmodifiedText?: string;
    modifiers?: number;
    windowsVirtualKeyCode?: number;
    nativeVirtualKeyCode?: number;
    location?: number;
  }): Promise<void> {
    if (!this.client) return;
    await this.client.Input.dispatchKeyEvent({
      modifiers: 0,
      ...params,
    }).catch(() => {});
  }

  /** Insert `text` at the page's caret, replacing the selection, as an IME would. */
  async insertText(text: string): Promise<void> {
    if (!this.client) return;
    await this.client.Input.insertText({ text }).catch(() => {});
  }

  async dispatchScroll(x: number, y: number, deltaX: number, deltaY: number): Promise<void> {
    await this.dispatchMouseEvent({
      type: 'mouseWheel',
      x,
      y,
      deltaX,
      deltaY,
    });
  }

  private async enableDebugDomains(): Promise<void> {
    if (!this.client) return;
    const { Runtime, Network, Log } = this.client;

    // Console messages via Runtime.consoleAPICalled
    await Runtime.enable().catch(() => {});
    Runtime.consoleAPICalled(({ type, args, timestamp, stackTrace }) => {
      const text = args.map((a: any) => a.value ?? a.description ?? '').join(' ');
      const frame = stackTrace?.callFrames?.[0];
      this.emit('console', {
        level: type,
        text,
        url: frame?.url,
        line: frame?.lineNumber,
        column: frame?.columnNumber,
        timestamp: timestamp ?? Date.now(),
      });
    });

    // JavaScript exceptions
    Runtime.exceptionThrown(({ timestamp, exceptionDetails }) => {
      const ex = exceptionDetails;
      const text = ex.exception?.description ?? ex.text ?? 'Unknown error';
      this.emit('error', {
        message: text,
        source: ex.url,
        line: ex.lineNumber,
        column: ex.columnNumber,
        stack: ex.stackTrace
          ? ex.stackTrace.callFrames
              .map(
                (f: any) =>
                  `  at ${f.functionName || '(anonymous)'} (${f.url}:${f.lineNumber}:${f.columnNumber})`,
              )
              .join('\n')
          : undefined,
        timestamp: timestamp ?? Date.now(),
      });
    });

    // Network requests — register event handlers FIRST so live events are never missed
    await Network.enable().catch(() => {});

    Network.requestWillBeSent(({ requestId, loaderId, request, timestamp, type }) => {
      this.networkActivity.started(requestId, loaderId, type);
      this.emit('network', {
        entry: {
          id: requestId,
          method: request.method,
          url: request.url,
          resourceType: type,
          startTime: timestamp * 1000,
          requestHeaders: request.headers,
          postData: request.postData,
        },
        phase: 'request' as const,
      });
    });

    Network.responseReceived(({ requestId, response, timestamp, type }) => {
      this.emit('network', {
        entry: {
          id: requestId,
          method: '',
          url: response.url,
          status: response.status,
          statusText: response.statusText,
          resourceType: type,
          mimeType: response.mimeType,
          endTime: timestamp * 1000,
          responseHeaders: response.headers,
        },
        phase: 'response' as const,
      });
    });

    try {
      Network.loadingFinished(({ requestId, timestamp, encodedDataLength }: any) => {
        this.networkActivity.ended(requestId);
        this.emit('network', {
          entry: {
            id: requestId,
            method: '',
            url: '',
            endTime: timestamp * 1000,
            size: encodedDataLength,
          },
          phase: 'completed' as const,
        });

        // Fetch response body asynchronously (fire-and-forget)
        Network.getResponseBody({ requestId })
          .then(({ body, base64Encoded }: any) => {
            if (body) {
              this.emit('network', {
                entry: {
                  id: requestId,
                  method: '',
                  url: '',
                  startTime: 0,
                  responseBody: body,
                  responseBodyBase64: base64Encoded,
                },
                phase: 'completed' as const,
              });
            }
          })
          .catch(() => {
            // Response body not available (e.g. redirects, cancelled)
          });
      });
    } catch {
      // loadingFinished may not be available in all CDP implementations
    }

    Network.loadingFailed(({ requestId, timestamp, errorText, type }) => {
      this.networkActivity.ended(requestId);
      this.emit('network', {
        entry: {
          id: requestId,
          method: '',
          url: '',
          resourceType: type,
          startTime: timestamp * 1000,
          failed: true,
          errorText,
        },
        phase: 'failed' as const,
      });
    });

    // Browser-level log entries (e.g. security warnings, deprecation notices)
    await Log.enable().catch(() => {});
    Log.entryAdded(({ entry }) => {
      this.emit('error', {
        message: entry.text,
        source: entry.url,
        line: entry.lineNumber,
        timestamp: entry.timestamp ?? Date.now(),
      });
    });

    // Backfill resources that loaded before CDP connected (JS, CSS, images, etc.)
    // Fire-and-forget so it never blocks event handler registration above
    this.backfillResourceTree().catch(() => {});
  }

  private async backfillResourceTree(): Promise<void> {
    if (!this.client) return;
    const { frameTree } = await this.client.Page.getResourceTree();
    const now = Date.now();
    const resources = frameTree.resources ?? [];
    for (const res of resources) {
      const id = `backfill-${res.url}`;
      this.emit('network', {
        entry: {
          id,
          method: 'GET',
          url: res.url,
          status: res.failed ? 0 : 200,
          resourceType: res.type,
          mimeType: res.mimeType,
          size: res.contentSize ?? undefined,
          startTime: now,
          endTime: now,
          duration: 0,
          failed: res.failed ?? false,
        },
        phase: 'request' as const,
      });
    }
  }

  getStats() {
    return {
      connected: this.connected,
      framesReceived: this.frameCount,
      host: this.options.host,
      port: this.options.port,
    };
  }

  async disconnect(): Promise<void> {
    this.ackAbort.abort();
    if (this.client) {
      await this.client.Page.stopScreencast().catch(() => {});
      await this.client.close();
      this.client = null;
      this.connected = false;
    }
  }
}

/**
 * Wait until Chrome's debugging port is accepting connections.
 */
export async function waitForChrome(host: string, port: number, timeoutMs = 30_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://${host}:${port}/json/version`);
      if (res.ok) {
        return;
      }
    } catch {
      // not ready yet
    }
    await effectSleep(500);
  }

  throw new Error(`[waitForChrome] Timeout: Chrome not ready after ${timeoutMs}ms`);
}
