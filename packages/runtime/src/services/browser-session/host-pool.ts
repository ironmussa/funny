/**
 * One browser host per user: connects to the local Electron desktop relay when
 * available and enabled (`EmbeddedBrowserHost`), or launches a headless
 * Chromium (`BrowserHost`) otherwise. Kept warm briefly after its last tab
 * closes.
 */

import type { Page } from 'playwright';

import { log } from '../../lib/logger.js';
import {
  BrowserHost,
  profileDirFor,
  resolveChromiumBinary,
} from '../browser-automation/browser-host.js';
import {
  attachDownloadCapture,
  type DownloadCapture,
  type DownloadEvent,
} from '../browser-automation/download-capture.js';
import {
  EmbeddedBrowserHost,
  embeddedProfileEndpoint,
  probeDesktopRelay,
  type BrowserHostLike,
  type DesktopRelayProbe,
  type DesktopRelayTarget,
} from '../browser-automation/embedded-browser-host.js';
import { installPageAudio } from '../browser-automation/page-audio.js';
import { assertPlaywrightSessions } from '../browser-engine/engine.js';
import { downloadsDirFor } from './downloads.js';
import { BASE_PORT, HOST_GRACE_MS, NS, VIEWPORT_HEIGHT, VIEWPORT_WIDTH } from './session-record.js';

interface HostEntry {
  host: BrowserHostLike | null;
  /** The host's download capture, to cancel a download over a session's cap. */
  downloads: DownloadCapture | null;
  launching: Promise<BrowserHostLike> | null;
  /** Why the user's host is headless Chromium and not the desktop app's browser. */
  headlessReason: string | null;
  graceTimer: ReturnType<typeof setTimeout> | null;
}

/** What the pool asks of the session manager that owns it. */
export interface BrowserHostPoolDeps {
  /** The user's browser host exited/disconnected (already forgotten by the pool). */
  onHostExit(userId: string, detail: string): void;
  /** The audio setting of the session that owns a page. */
  pageAudioMuted(page: Page): boolean;
  /** Whether the user still has an open session. */
  userHasSessions(userId: string): boolean;
  /** A download of the user's host began or progressed (openspec `browser-downloads`). */
  onDownloadEvent?(userId: string, event: DownloadEvent): void;
  /** Optional override for the downloads folder (used in tests). */
  downloadsDir?: (userId: string) => string;
  /** Optional override for resolving the desktop relay (used in tests). */
  resolveDesktopRelay?: () => Promise<DesktopRelayProbe>;
  /** Optional override for connecting to the embedded host (used in tests). */
  connectEmbeddedHost?: (
    target: DesktopRelayTarget,
    onExit: (detail: string) => void,
  ) => Promise<BrowserHostLike>;
  /** Optional override for launching the headless host (used in tests). */
  launchHeadlessHost?: (
    userId: string,
    onExit: (detail: string) => void,
  ) => Promise<BrowserHostLike>;
}

export class BrowserHostPool {
  private hosts = new Map<string, HostEntry>();

  constructor(private readonly deps: BrowserHostPoolDeps) {}

  private async allocatePort(): Promise<number> {
    const { findAvailablePort } = await import('@funny/core/ports');
    const used = new Set<number>();
    for (const entry of this.hosts.values()) if (entry.host) used.add(entry.host.port);
    return findAvailablePort(BASE_PORT, used);
  }

  /** Return the currently active host for `userId` without launching one. */
  currentHostFor(userId: string): BrowserHostLike | null {
    const entry = this.hosts.get(userId);
    return entry?.host?.alive ? entry.host : null;
  }

  /** The user's browser host, connecting/launching on demand (concurrent callers share one launch). */
  async hostFor(userId: string): Promise<BrowserHostLike> {
    // openspec agent-browser-engine (D9): no Playwright browser on a runner set to another engine.
    assertPlaywrightSessions();
    let entry = this.hosts.get(userId);
    if (!entry) {
      entry = {
        host: null,
        downloads: null,
        launching: null,
        headlessReason: null,
        graceTimer: null,
      };
      this.hosts.set(userId, entry);
    }
    if (entry.graceTimer) {
      clearTimeout(entry.graceTimer);
      entry.graceTimer = null;
    }
    const current = entry.host;
    if (current?.alive) {
      if (!(await this.desktopAppAppeared(userId, current))) return current;
      // The desktop app opened after this headless Chromium started: no session
      // uses it, so close it and connect to the app's browser instead.
      if (entry.host === current) {
        log.info('Desktop app browser is now available; closing headless Chromium', {
          namespace: NS,
        });
        entry.host = null;
        void entry.downloads?.detach();
        entry.downloads = null;
        await current.shutdown();
      }
      if (entry.host?.alive) return entry.host;
    }
    if (entry.launching) return entry.launching;

    const launching = this.createHost(userId, entry);
    entry.launching = launching;
    try {
      const host = await launching;
      entry.host = host;
      entry.downloads = await this.captureDownloads(userId, host);
      return host;
    } finally {
      entry.launching = null;
    }
  }

  /**
   * Why the user's current or last host is headless Chromium rather than the
   * desktop app's browser; null when it is the desktop app's.
   */
  headlessReasonFor(userId: string): string | null {
    return this.hosts.get(userId)?.headlessReason ?? null;
  }

  /**
   * Whether the user's headless Chromium should give way to the desktop app's
   * browser: the app answers now and no open session uses the headless host.
   * The relay is only probed when a host is created, so without this a desktop
   * app opened after the first browser_open is never used while that Chromium
   * lives.
   */
  private async desktopAppAppeared(userId: string, host: BrowserHostLike): Promise<boolean> {
    if (host.kind === 'embedded' || this.deps.userHasSessions(userId)) return false;
    const probe = await (this.deps.resolveDesktopRelay ?? (() => probeDesktopRelay()))();
    return probe.target !== null;
  }

  private async createHost(userId: string, entry: HostEntry): Promise<BrowserHostLike> {
    // The host this callback belongs to, once launched: the exit of a host the
    // pool already replaced must not close the sessions of its successor.
    let created: BrowserHostLike | null = null;
    const onExit = (detail: string) => this.onHostExit(userId, detail, created);
    const probe = await (this.deps.resolveDesktopRelay ?? (() => probeDesktopRelay()))();
    entry.headlessReason = probe.target ? null : probe.reason;

    if (probe.target) {
      // The user's own profile on the desktop app, never another user's.
      const relayTarget = {
        ...probe.target,
        endpoint: embeddedProfileEndpoint(probe.target.endpoint, userId),
      };
      const host = this.deps.connectEmbeddedHost
        ? await this.deps.connectEmbeddedHost(relayTarget, onExit)
        : await this.connectEmbedded(relayTarget, onExit);
      created = host;
      this.hookAudioMute(host);
      return host;
    }

    log.info('Desktop app browser not available, using headless Chromium', {
      namespace: NS,
      reason: probe.reason,
    });
    try {
      const host = this.deps.launchHeadlessHost
        ? await this.deps.launchHeadlessHost(userId, onExit)
        : await this.launchHeadless(userId, onExit);
      created = host;
      this.hookAudioMute(host);
      return host;
    } catch (cause) {
      // Say which browser failed and why it was the one used, so a headless
      // crash is not read as the desktop app's browser failing.
      const message = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`${message}\n${headlessFallbackNote(probe.reason)}`, { cause });
    }
  }

  private async connectEmbedded(
    target: DesktopRelayTarget,
    onExit: (detail: string) => void,
  ): Promise<BrowserHostLike> {
    const result = await EmbeddedBrowserHost.connect({
      endpoint: target.endpoint,
      port: target.port,
      instanceId: target.instanceId,
      onExit,
    });
    if (result.isErr()) throw result.error;
    return result.value;
  }

  private async launchHeadless(
    userId: string,
    onExit: (detail: string) => void,
  ): Promise<BrowserHostLike> {
    const binary = await resolveChromiumBinary();
    const port = await this.allocatePort();
    const result = await BrowserHost.launch({
      binary,
      port,
      profileDir: profileDirFor(userId),
      windowWidth: VIEWPORT_WIDTH,
      windowHeight: VIEWPORT_HEIGHT,
      onExit,
    });
    if (result.isErr()) throw result.error;
    return result.value;
  }

  /** Save the host's downloads in the user's folder and report them; null when the host refuses. */
  private async captureDownloads(
    userId: string,
    host: BrowserHostLike,
  ): Promise<DownloadCapture | null> {
    const onDownloadEvent = this.deps.onDownloadEvent;
    if (!onDownloadEvent) return null;
    const dir = (this.deps.downloadsDir ?? downloadsDirFor)(userId);
    const capture = await attachDownloadCapture(host.browser, dir, (event) =>
      onDownloadEvent(userId, event),
    );
    if (capture.isErr()) {
      log.warn('Browser downloads are not captured on this host', {
        namespace: NS,
        kind: host.kind,
        error: capture.error.message,
      });
      return null;
    }
    return capture.value;
  }

  /** Cancel one of the user's downloads (a session went over its byte cap). */
  cancelDownload(userId: string, guid: string): void {
    void this.hosts.get(userId)?.downloads?.cancel(guid);
  }

  private hookAudioMute(host: BrowserHostLike): void {
    // Safety net: every page of the profile is held muted from its first
    // script, even one no session tracks (it would play on the runner host).
    host.browser.contexts()[0]?.on('page', (page) => {
      void installPageAudio(page, () => this.deps.pageAudioMuted(page)).catch(() => {});
    });
  }

  private onHostExit(userId: string, detail: string, exited: BrowserHostLike | null): void {
    const entry = this.hosts.get(userId);
    // A host the pool already replaced (headless Chromium closed for the
    // desktop app): its sessions are gone, and the new host's must stay.
    if (exited && entry?.host && entry.host !== exited) return;
    if (entry) {
      entry.host = null;
      entry.downloads = null;
    }
    this.deps.onHostExit(userId, detail);
  }

  scheduleShutdownIfUnused(userId: string): void {
    const entry = this.hosts.get(userId);
    if (!entry?.host) return;
    if (this.deps.userHasSessions(userId) || entry.graceTimer) return;
    entry.graceTimer = setTimeout(() => {
      entry.graceTimer = null;
      const stillUnused = !this.deps.userHasSessions(userId);
      if (stillUnused && entry.host) {
        const host = entry.host;
        entry.host = null;
        void entry.downloads?.detach();
        entry.downloads = null;
        void host.shutdown();
      }
    }, HOST_GRACE_MS);
    entry.graceTimer.unref?.();
  }

  /** Stop the user's browser host (waiting out a launch in flight) and forget it. */
  async shutdownFor(userId: string): Promise<void> {
    const entry = this.hosts.get(userId);
    if (entry?.launching) await entry.launching.catch(() => {});
    if (entry?.graceTimer) clearTimeout(entry.graceTimer);
    if (entry?.host) await entry.host.shutdown();
    this.hosts.delete(userId);
  }

  /** Stop every browser host — used on runner shutdown. */
  async shutdownAll(): Promise<void> {
    const hosts = Array.from(this.hosts.values());
    this.hosts.clear();
    await Promise.all(
      hosts.map(async (entry) => {
        if (entry.graceTimer) clearTimeout(entry.graceTimer);
        if (entry.launching) await entry.launching.catch(() => {});
        if (entry.host) await entry.host.shutdown();
      }),
    );
  }
}

/** The line that tells the agent the browser is headless Chromium, and why. */
function headlessFallbackNote(reason: string): string {
  return `This was the runner's headless Chromium, not the funny desktop app's browser panel: ${reason}.`;
}

/** Which browser the session is in: the desktop app's panel, or headless Chromium and why. */
export function browserHostNote(
  hostKind: BrowserHostLike['kind'],
  headlessReason: string | null,
): string {
  if (hostKind === 'embedded') return "Browser: the funny desktop app's browser panel.";
  return headlessReason
    ? `Browser: headless Chromium on the runner. ${headlessFallbackNote(headlessReason)}`
    : 'Browser: headless Chromium on the runner.';
}
