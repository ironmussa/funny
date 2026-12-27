import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import {
  session,
  WebContentsView,
  type BrowserWindow,
  type DownloadItem,
  type Session,
} from 'electron';
import { z } from 'zod';

import type { BrowserBoundsRect } from '../ipc-channels.js';
import {
  type CdpPayload,
  type ProfileKey,
  type RelayAdapter,
  type RelayBrowserVersion,
  type RelayTab,
  type TabSessionLike,
} from '../relay/types.js';
import {
  buildChromeUserAgent,
  cdpDownloadState,
  computeTabBounds,
  type ContentSize,
  type ElectronDownloadState,
  ephemeralPartitionForContext,
  isEmbeddedPagePermissionAllowed,
  persistentPartitionForUser,
  pickTabSession,
  resolveDownloadTargetPath,
} from './tab-policy.js';
import {
  createUserInputGuard,
  type UserInputGuard,
  type UserInputKind,
} from './user-input-guard.js';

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
  readonly profileKey: ProfileKey;
  readonly view: WebContentsView;
  lastRect: BrowserBoundsRect | null;
  /** Placed in a panel's area (else parked, see `computeTabBounds`). */
  shown: boolean;
  /** Tells the user's clicks, keys and scrolls apart from the agent's CDP input. */
  readonly inputGuard: UserInputGuard;
}

export interface EmbeddedTabManagerOptions {
  window: BrowserWindow;
  onTabCreated?: (tab: RelayTab) => void;
  /** A tab ended; its profile, so only that profile's connections hear of it. */
  onTabClosed?: (targetId: string, profileKey: ProfileKey) => void;
  /** A download of a profile's tab began or progressed, as the CDP event the runner reads. */
  onDownloadEvent?: (profileKey: ProfileKey, method: string, params: CdpPayload) => void;
  /** The user clicked, typed or scrolled in a tab (not the agent): they take the page. */
  onUserInput?: (targetId: string) => void;
}

export class EmbeddedTabManager implements RelayAdapter {
  private readonly hostWindow: BrowserWindow;
  /** The persistent session of each profile (one funny user), created on first use. */
  private readonly profileSessions = new Map<ProfileKey, Session>();
  private readonly userAgent: string;
  private readonly chromeVersion: string;
  private readonly onTabCreated?: (tab: RelayTab) => void;
  private readonly onTabClosed?: (targetId: string, profileKey: ProfileKey) => void;
  private readonly onUserInput?: (targetId: string) => void;
  private readonly onDownloadEvent?: (
    profileKey: ProfileKey,
    method: string,
    params: CdpPayload,
  ) => void;

  private readonly tabs = new Map<string, ManagedTab>();
  private readonly ephemeralSessions = new Map<string, Session>();
  /** The profile that created each ephemeral context. */
  private readonly contextProfiles = new Map<string, ProfileKey>();
  private readonly wiredDownloadSessions = new WeakSet<Session>();
  /** Each profile's CDP download behavior: one funny user never sets another's. */
  private readonly downloadSettings = new Map<
    ProfileKey,
    { behavior: string; path: string | null }
  >();

  /** The running downloads by guid, each with the profile it belongs to. */
  private readonly downloads = new Map<string, { profileKey: ProfileKey; item: DownloadItem }>();

  constructor(opts: EmbeddedTabManagerOptions) {
    this.hostWindow = opts.window;
    this.onTabCreated = opts.onTabCreated;
    this.onTabClosed = opts.onTabClosed;
    this.onDownloadEvent = opts.onDownloadEvent;
    this.onUserInput = opts.onUserInput;
    this.chromeVersion = process.versions.chrome || '130.0.0.0';
    this.userAgent = buildChromeUserAgent(this.chromeVersion);
    this.hostWindow.on('resize', () => this.reparkTabs());
  }

  /** The persistent session of a profile: its own partition, never another user's. */
  private profileSession(profileKey: ProfileKey): Session {
    let profile = this.profileSessions.get(profileKey);
    if (!profile) {
      profile = session.fromPartition(persistentPartitionForUser(profileKey));
      this.configureSession(profile, profileKey);
      this.profileSessions.set(profileKey, profile);
    }
    return profile;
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
      const popup = this.createTab(
        popupUrl || 'about:blank',
        browserContextId,
        managed.profileKey,
        managed.targetId,
      );
      // A popup of a context disposed meanwhile opens nowhere (see `pickTabSession`).
      popup.then(
        (childTab) => this.onTabCreated?.(childTab),
        () => {},
      );
      return { action: 'deny' };
    });

    // The user driving the native view takes the page from the agent
    // (`user-input-guard.ts` drops the agent's own CDP input).
    const userInput = (kind: UserInputKind) => {
      if (managed.inputGuard.isUserInput(kind)) this.onUserInput?.(managed.targetId);
    };
    wc.on('before-mouse-event', (_event, mouse) => {
      if (mouse.type === 'mouseDown') userInput('pointer');
    });
    wc.on('before-input-event', (_event, input) => {
      if (input.type === 'keyDown') userInput('key');
    });
    wc.on('input-event', (_event, input) => {
      if (input.type === 'mouseWheel') userInput('pointer');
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
      this.onTabClosed?.(managed.targetId, managed.profileKey);
    });
  }

  async createTab(
    url: string,
    browserContextId: string | undefined,
    profileKey: ProfileKey,
    /** The tab whose page opened this one (a popup). */
    openerId?: string,
  ): Promise<RelayTab> {
    const tabSession = pickTabSession(browserContextId, this.ephemeralSessions, () =>
      this.profileSession(profileKey),
    );
    if (!tabSession) throw new Error('No browser context with given id found');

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
    // A popup is as muted as the page that opened it, before the runner attaches to it.
    const opener = openerId ? this.tabs.get(openerId) : undefined;
    if (opener && !opener.isDestroyed()) {
      wc.setAudioMuted(opener.view.webContents.isAudioMuted());
    }
    const targetId = await this.resolveTargetId(wc);
    const inputGuard = createUserInputGuard();

    const managed: ManagedTab = {
      targetId,
      browserContextId: browserContextId ?? null,
      profileKey,
      openerId: openerId ?? null,
      cdp: inputGuard.wrap(wc.debugger),
      session: wrapElectronSession(tabSession),
      view,
      lastRect: null,
      shown: false,
      inputGuard,
      getTitle: () => wc.getTitle(),
      getUrl: () => wc.getURL(),
      isDestroyed: () => wc.isDestroyed(),
      close: () => {
        if (!wc.isDestroyed()) wc.close();
      },
      setAudioMuted: (muted) => wc.setAudioMuted(muted),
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

  createBrowserContext(profileKey: ProfileKey): string {
    const contextId = randomUUID().replace(/-/g, '').toUpperCase();
    this.contextProfiles.set(contextId, profileKey);
    const ephemeral = session.fromPartition(ephemeralPartitionForContext(contextId), {
      cache: false,
    });
    this.configureSession(ephemeral, profileKey);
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
    this.contextProfiles.delete(browserContextId);
    if (ephemeral) {
      await ephemeral.clearStorageData().catch(() => {});
    }
  }

  listBrowserContextIds(profileKey: ProfileKey): string[] {
    return [...this.ephemeralSessions.keys()].filter(
      (id) => this.contextProfiles.get(id) === profileKey,
    );
  }

  getSessionForContext(
    browserContextId: string | undefined,
    profileKey: ProfileKey,
  ): TabSessionLike | undefined {
    const s = browserContextId
      ? this.ephemeralSessions.get(browserContextId)
      : this.profileSession(profileKey);
    return s ? wrapElectronSession(s) : undefined;
  }

  setDownloadBehavior(
    behavior: string,
    downloadPath: string | undefined,
    profileKey: ProfileKey,
  ): void {
    this.downloadSettings.set(profileKey, { behavior, path: downloadPath ?? null });
  }

  cancelDownload(guid: string, profileKey: ProfileKey): boolean {
    const download = this.downloads.get(guid);
    if (download?.profileKey !== profileKey) return false;
    download.item.cancel();
    return true;
  }

  async clearProfile(profileKey: ProfileKey): Promise<void> {
    const profile = this.profileSession(profileKey);
    await profile.clearStorageData();
    await profile.clearCache();
  }

  setTabBounds(targetId: string, rect: BrowserBoundsRect | null): void {
    const tab = this.tabs.get(targetId);
    if (!tab || tab.isDestroyed()) return;
    const hasArea = rect !== null && rect.width > 0 && rect.height > 0;
    if (hasArea) tab.lastRect = rect;
    tab.shown = hasArea;
    tab.view.setBounds(computeTabBounds(rect, tab.lastRect, this.contentSize()));
    tab.view.setVisible(true);
  }

  /** Zoom a tab's page; a device size larger than the panel is shown scaled down. */
  setTabZoom(targetId: string, factor: number): void {
    const tab = this.tabs.get(targetId);
    if (!tab || tab.isDestroyed()) return;
    tab.view.webContents.setZoomFactor(factor);
  }

  private contentSize(): ContentSize {
    if (this.hostWindow.isDestroyed()) return { width: 1, height: 1 };
    return this.hostWindow.getContentBounds();
  }

  /** Park every tab: the page that showed them is gone, and shows its tab again when it is back. */
  parkAllTabs(): void {
    for (const [targetId, tab] of this.tabs) {
      if (tab.shown && !tab.isDestroyed()) this.setTabBounds(targetId, null);
    }
  }

  /** The window changed size: keep every parked tab's pixel inside its content area. */
  private reparkTabs(): void {
    for (const tab of this.tabs.values()) {
      if (tab.shown || tab.isDestroyed()) continue;
      tab.view.setBounds(computeTabBounds(null, tab.lastRect, this.contentSize()));
    }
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

  /**
   * A session of `profileKey`: pages get only the permissions of
   * `isEmbeddedPagePermissionAllowed` (Electron grants all of them to a session
   * without handlers), and downloads follow that profile's behavior only.
   */
  private configureSession(targetSession: Session, profileKey: ProfileKey): void {
    targetSession.setUserAgent(this.userAgent);
    targetSession.setPermissionRequestHandler((_webContents, permission, callback) =>
      callback(isEmbeddedPagePermissionAllowed(permission)),
    );
    targetSession.setPermissionCheckHandler((_webContents, permission) =>
      isEmbeddedPagePermissionAllowed(permission),
    );
    if (this.wiredDownloadSessions.has(targetSession)) return;
    this.wiredDownloadSessions.add(targetSession);

    targetSession.on('will-download', (_event, item: DownloadItem, webContents) => {
      const settings = this.downloadSettings.get(profileKey);
      if (settings?.behavior === 'deny') {
        item.cancel();
        return;
      }
      const guid = randomUUID();
      if (settings?.path) {
        mkdirSync(settings.path, { recursive: true });
        // `allowAndName` saves under the guid, as Chromium does; the runner names the file.
        item.setSavePath(
          settings.behavior === 'allowAndName'
            ? join(settings.path, guid)
            : resolveDownloadTargetPath(settings.path, item.getFilename()),
        );
      }
      this.downloads.set(guid, { profileKey, item });
      item.once('done', () => this.downloads.delete(guid));
      this.reportDownload(profileKey, guid, item, webContents);
    });
  }

  /** Report an Electron download as the CDP events the runner's capture reads. */
  private reportDownload(
    profileKey: ProfileKey,
    guid: string,
    item: DownloadItem,
    webContents: Electron.WebContents | undefined,
  ): void {
    const emit = this.onDownloadEvent;
    if (!emit) return;
    const frameId = [...this.tabs.values()].find(
      (t) => t.view.webContents === webContents,
    )?.targetId;
    const begin: CdpPayload = { guid, url: item.getURL(), suggestedFilename: item.getFilename() };
    if (frameId) begin.frameId = frameId;
    emit(profileKey, 'Browser.downloadWillBegin', begin);
    const progress = (state: ElectronDownloadState, done: boolean) =>
      emit(profileKey, 'Browser.downloadProgress', {
        guid,
        receivedBytes: item.getReceivedBytes(),
        totalBytes: item.getTotalBytes(),
        state: cdpDownloadState(state, done),
      });
    item.on('updated', (_e, state) => progress(state, false));
    item.once('done', (_e, state) => progress(state, true));
  }
}
