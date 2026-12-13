import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';

import {
  session,
  WebContentsView,
  type BrowserWindow,
  type DownloadItem,
  type Session,
} from 'electron';
import { z } from 'zod';

import type { BrowserBoundsRect } from '../ipc-channels.js';
import type {
  RelayAdapter,
  RelayBrowserVersion,
  RelayTab,
  TabSessionLike,
} from '../relay/types.js';
import {
  buildChromeUserAgent,
  computeTabBounds,
  ephemeralPartitionForContext,
  persistentPartitionForUser,
  resolveDownloadTargetPath,
} from './tab-policy.js';

const targetInfoResponseSchema = z.object({
  targetInfo: z
    .object({
      targetId: z.string().min(1),
    })
    .optional(),
});

function wrapElectronSession(s: Session): TabSessionLike {
  return {
    cookies: {
      get: (filter) => s.cookies.get(filter),
      set: (details) => s.cookies.set(details),
      remove: (url, name) => s.cookies.remove(url, name),
    },
    clearStorageData: () => s.clearStorageData(),
  };
}

interface ManagedTab extends RelayTab {
  readonly view: WebContentsView;
  lastRect: BrowserBoundsRect | null;
}

export interface EmbeddedTabManagerOptions {
  window: BrowserWindow;
  userId?: string;
  onTabCreated?: (tab: RelayTab) => void;
  onTabClosed?: (targetId: string) => void;
}

export class EmbeddedTabManager implements RelayAdapter {
  private readonly hostWindow: BrowserWindow;
  private readonly defaultSession: Session;
  private readonly userAgent: string;
  private readonly chromeVersion: string;
  private readonly onTabCreated?: (tab: RelayTab) => void;
  private readonly onTabClosed?: (targetId: string) => void;

  private readonly tabs = new Map<string, ManagedTab>();
  private readonly ephemeralSessions = new Map<string, Session>();
  private readonly wiredDownloadSessions = new WeakSet<Session>();
  private downloadBehavior = 'default';
  private downloadPath: string | null = null;

  constructor(opts: EmbeddedTabManagerOptions) {
    this.hostWindow = opts.window;
    this.onTabCreated = opts.onTabCreated;
    this.onTabClosed = opts.onTabClosed;
    this.chromeVersion = process.versions.chrome || '130.0.0.0';
    this.userAgent = buildChromeUserAgent(this.chromeVersion);

    this.defaultSession = session.fromPartition(
      persistentPartitionForUser(opts.userId ?? 'default'),
    );
    this.configureSession(this.defaultSession);
  }

  getVersion(): RelayBrowserVersion {
    return {
      protocolVersion: '1.3',
      product: `Chrome/${this.chromeVersion}`,
      revision: '',
      userAgent: this.userAgent,
      jsVersion: process.versions.v8 || '',
    };
  }

  listTabs(): RelayTab[] {
    return [...this.tabs.values()];
  }

  getTab(targetId: string): RelayTab | undefined {
    return this.tabs.get(targetId);
  }

  private async resolveTargetId(wc: WebContentsView['webContents']): Promise<string> {
    if (!wc.debugger.isAttached()) {
      wc.debugger.attach('1.3');
    }
    const rawInfo = await wc.debugger.sendCommand('Target.getTargetInfo');
    const parsedInfo = targetInfoResponseSchema.safeParse(rawInfo);
    return (
      (parsedInfo.success ? parsedInfo.data.targetInfo?.targetId : undefined) ||
      randomUUID().replace(/-/g, '').toUpperCase()
    );
  }

  private wireTabLifecycle(managed: ManagedTab, browserContextId?: string): void {
    const wc = managed.view.webContents;
    // Popups become another embedded tab in the same profile, never a native window.
    wc.setWindowOpenHandler(({ url: popupUrl }) => {
      void this.createTab(popupUrl || 'about:blank', browserContextId).then((childTab) => {
        this.onTabCreated?.(childTab);
      });
      return { action: 'deny' };
    });

    wc.once('destroyed', () => {
      this.tabs.delete(managed.targetId);
      if (!this.hostWindow.isDestroyed()) {
        try {
          this.hostWindow.contentView.removeChildView(managed.view);
        } catch {
          // View already removed.
        }
      }
      this.onTabClosed?.(managed.targetId);
    });
  }

  async createTab(url: string, browserContextId?: string): Promise<RelayTab> {
    const tabSession = browserContextId
      ? (this.ephemeralSessions.get(browserContextId) ?? this.defaultSession)
      : this.defaultSession;

    const view = new WebContentsView({
      webPreferences: {
        session: tabSession,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    const wc = view.webContents;
    wc.setBackgroundThrottling(false);
    wc.setUserAgent(this.userAgent);
    const targetId = await this.resolveTargetId(wc);

    const managed: ManagedTab = {
      targetId,
      browserContextId: browserContextId ?? null,
      cdp: wc.debugger,
      session: wrapElectronSession(tabSession),
      view,
      lastRect: null,
      getTitle: () => wc.getTitle(),
      getUrl: () => wc.getURL(),
      isDestroyed: () => wc.isDestroyed(),
      close: () => {
        if (!wc.isDestroyed()) wc.close();
      },
      focus: () => {
        if (!wc.isDestroyed()) wc.focus();
      },
    };

    this.tabs.set(targetId, managed);
    this.mountTabView(view);
    this.wireTabLifecycle(managed, browserContextId);

    // A WebContentsView that never navigated has no renderer and queues page CDP forever.
    await wc.loadURL(url || 'about:blank').catch(() => {});
    this.setTabBounds(targetId, managed.lastRect);
    return managed;
  }

  private mountTabView(view: WebContentsView): void {
    if (this.hostWindow.isDestroyed()) return;
    this.hostWindow.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, width: 1280, height: 800 });
    view.setVisible(true);
  }

  closeTab(targetId: string): boolean {
    const tab = this.tabs.get(targetId);
    if (!tab) return false;
    tab.close();
    return true;
  }

  activateTab(targetId: string): void {
    const tab = this.tabs.get(targetId);
    tab?.focus?.();
  }

  createBrowserContext(): string {
    const contextId = randomUUID().replace(/-/g, '').toUpperCase();
    const ephemeral = session.fromPartition(ephemeralPartitionForContext(contextId), {
      cache: false,
    });
    this.configureSession(ephemeral);
    this.ephemeralSessions.set(contextId, ephemeral);
    return contextId;
  }

  async disposeBrowserContext(browserContextId: string): Promise<void> {
    for (const tab of [...this.tabs.values()]) {
      if (tab.browserContextId === browserContextId) {
        tab.close();
      }
    }
    const ephemeral = this.ephemeralSessions.get(browserContextId);
    this.ephemeralSessions.delete(browserContextId);
    if (ephemeral) {
      await ephemeral.clearStorageData().catch(() => {});
    }
  }

  listBrowserContextIds(): string[] {
    return [...this.ephemeralSessions.keys()];
  }

  getSessionForContext(browserContextId?: string): TabSessionLike | undefined {
    const s = browserContextId ? this.ephemeralSessions.get(browserContextId) : this.defaultSession;
    return s ? wrapElectronSession(s) : undefined;
  }

  setDownloadBehavior(behavior: string, downloadPath?: string): void {
    this.downloadBehavior = behavior;
    this.downloadPath = downloadPath ?? null;
  }

  async clearProfile(): Promise<void> {
    await this.defaultSession.clearStorageData();
    await this.defaultSession.clearCache();
  }

  setTabBounds(targetId: string, rect: BrowserBoundsRect | null): void {
    const tab = this.tabs.get(targetId);
    if (!tab || tab.isDestroyed()) return;
    const hasArea = rect !== null && rect.width > 0 && rect.height > 0;
    if (hasArea) tab.lastRect = rect;
    tab.view.setBounds(computeTabBounds(rect, tab.lastRect));
    tab.view.setVisible(true);
  }

  async captureStill(targetId: string): Promise<string | null> {
    const tab = this.tabs.get(targetId);
    if (!tab || tab.isDestroyed()) return null;
    const image = await tab.view.webContents.capturePage();
    return image.toDataURL();
  }

  dispose(): void {
    for (const tab of [...this.tabs.values()]) {
      tab.close();
    }
    this.tabs.clear();
  }

  private configureSession(targetSession: Session): void {
    targetSession.setUserAgent(this.userAgent);
    if (this.wiredDownloadSessions.has(targetSession)) return;
    this.wiredDownloadSessions.add(targetSession);

    targetSession.on('will-download', (_event, item: DownloadItem) => {
      if (this.downloadBehavior === 'deny') {
        item.cancel();
        return;
      }
      if (this.downloadPath) {
        mkdirSync(this.downloadPath, { recursive: true });
        item.setSavePath(resolveDownloadTargetPath(this.downloadPath, item.getFilename()));
      }
    });
  }
}
