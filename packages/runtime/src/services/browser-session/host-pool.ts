/**
 * One browser host per user: connects to the local Electron desktop relay when
 * available and enabled (`EmbeddedBrowserHost`), or launches a headless
 * Chromium (`BrowserHost`) otherwise. Kept warm briefly after its last tab
 * closes.
 */

import type { Page } from 'playwright';

import {
  BrowserHost,
  profileDirFor,
  resolveChromiumBinary,
} from '../browser-automation/browser-host.js';
import {
  EmbeddedBrowserHost,
  embeddedProfileEndpoint,
  resolveDesktopRelayConfig,
  type BrowserHostLike,
  type DesktopRelayTarget,
} from '../browser-automation/embedded-browser-host.js';
import { installPageAudio } from '../browser-automation/page-audio.js';
import { BASE_PORT, HOST_GRACE_MS, VIEWPORT_HEIGHT, VIEWPORT_WIDTH } from './session-record.js';

interface HostEntry {
  host: BrowserHostLike | null;
  launching: Promise<BrowserHostLike> | null;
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
  /** Optional override for resolving the desktop relay (used in tests). */
  resolveDesktopRelay?: () => Promise<DesktopRelayTarget | null>;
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
    let entry = this.hosts.get(userId);
    if (!entry) {
      entry = { host: null, launching: null, graceTimer: null };
      this.hosts.set(userId, entry);
    }
    if (entry.graceTimer) {
      clearTimeout(entry.graceTimer);
      entry.graceTimer = null;
    }
    if (entry.host?.alive) return entry.host;
    if (entry.launching) return entry.launching;

    const launching = this.createHost(userId);
    entry.launching = launching;
    try {
      const host = await launching;
      entry.host = host;
      return host;
    } finally {
      entry.launching = null;
    }
  }

  private async createHost(userId: string): Promise<BrowserHostLike> {
    const onExit = (detail: string) => this.onHostExit(userId, detail);
    const resolveRelay = this.deps.resolveDesktopRelay ?? (() => resolveDesktopRelayConfig());
    const relay = await resolveRelay();
    // The user's own profile on the desktop app, never another user's.
    const relayTarget = relay
      ? { ...relay, endpoint: embeddedProfileEndpoint(relay.endpoint, userId) }
      : null;

    if (relayTarget) {
      const host = this.deps.connectEmbeddedHost
        ? await this.deps.connectEmbeddedHost(relayTarget, onExit)
        : await this.connectEmbedded(relayTarget, onExit);
      this.hookAudioMute(host);
      return host;
    }

    const host = this.deps.launchHeadlessHost
      ? await this.deps.launchHeadlessHost(userId, onExit)
      : await this.launchHeadless(userId, onExit);
    this.hookAudioMute(host);
    return host;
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

  private hookAudioMute(host: BrowserHostLike): void {
    // Safety net: every page of the profile is held muted from its first
    // script, even one no session tracks (it would play on the runner host).
    host.browser.contexts()[0]?.on('page', (page) => {
      void installPageAudio(page, () => this.deps.pageAudioMuted(page)).catch(() => {});
    });
  }

  private onHostExit(userId: string, detail: string): void {
    const entry = this.hosts.get(userId);
    if (entry) entry.host = null;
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
