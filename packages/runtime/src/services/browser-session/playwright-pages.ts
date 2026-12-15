/**
 * @domain subdomain: Browser Automation
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * What the Playwright engine learns from a session's pages (openspec
 * `agent-browser-engine`, D9): main-frame navigation, dialogs, console
 * errors, popups the session follows, a closed tab it returns from, and page
 * audio. The agent-browser engine gets navigation and dialogs from the panel's
 * `ChromeSession` instead (`browser-session-manager.ts`).
 */

import type { BrowserSessionClosedReason } from '@funny/shared';
import type { Page } from 'playwright';

import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import { applyPageAudio, installPageAudio } from '../browser-automation/page-audio.js';
import {
  errorMessage,
  MAX_CONSOLE_ERRORS,
  NS,
  type BrowserSession,
  type PlaywrightBackend,
} from './session-record.js';

export interface PlaywrightPagesDeps {
  sessions(): Iterable<BrowserSession>;
  setUrl(s: BrowserSession, url: string): void;
  emitDialog(s: BrowserSession): void;
  attachChromeSession(s: BrowserSession, targetId: string): Promise<void>;
  closeAndLog(sessionId: string, reason: BrowserSessionClosedReason): void;
}

export class PlaywrightPages {
  constructor(private readonly deps: PlaywrightPagesDeps) {}

  /** Watch a tab's page and hold its audio at the session's setting. */
  async hook(s: BrowserSession, backend: PlaywrightBackend, page: Page): Promise<void> {
    this.watch(s, backend, page);
    await installPageAudio(page, () => this.pageAudioMuted(page)).catch((cause: unknown) => {
      log.warn('Could not hook page audio', {
        namespace: NS,
        sessionId: s.sessionId,
        error: errorMessage(cause),
      });
    });
  }

  /** Apply the session's audio setting to all its pages. */
  async setAudio(backend: PlaywrightBackend, muted: boolean): Promise<void> {
    await Promise.all(
      [backend.tab, ...backend.backgroundTabs].map((tab) => applyPageAudio(tab.page, muted)),
    );
    metric('browser_session.audio_changed', 1, {
      type: 'sum',
      attributes: { muted: String(muted) },
    });
  }

  /** The audio setting of the session that owns a page; pages of no session stay muted. */
  pageAudioMuted(page: Page): boolean {
    for (const s of this.deps.sessions()) {
      if (s.backend.kind !== 'playwright') continue;
      const { tab, backgroundTabs } = s.backend;
      if (tab.page === page || backgroundTabs.some((t) => t.page === page)) return s.audioMuted;
    }
    return true;
  }

  /** Playwright-side listeners: navigation invalidates refs, dialogs, popups, errors. */
  private watch(s: BrowserSession, backend: PlaywrightBackend, page: Page): void {
    page.on('framenavigated', (frame) => {
      if (backend.tab.page !== page || frame !== page.mainFrame()) return;
      this.deps.setUrl(s, frame.url());
      s.refs.invalidate('navigation');
    });
    page.on('dialog', (dialog) => {
      if (backend.tab.page !== page) return;
      // Hold the dialog until the agent (browser_dialog) or the user (panel)
      // answers it; the page is frozen meanwhile.
      s.pendingDialog = {
        type: dialog.type(),
        message: dialog.message(),
        defaultValue: dialog.defaultValue(),
        answer: (accept, promptText) => (accept ? dialog.accept(promptText) : dialog.dismiss()),
      };
      this.deps.emitDialog(s);
      s.signals.emit('dialog');
    });
    page.on('console', (msg) => {
      if (backend.tab.page !== page || msg.type() !== 'error') return;
      s.consoleErrors.push(msg.text().slice(0, 500));
      if (s.consoleErrors.length > MAX_CONSOLE_ERRORS) s.consoleErrors.shift();
    });
    page.on('pageerror', (error) => {
      if (backend.tab.page !== page) return;
      s.consoleErrors.push(error.message.slice(0, 500));
      if (s.consoleErrors.length > MAX_CONSOLE_ERRORS) s.consoleErrors.shift();
    });
    page.on('close', () => {
      if (backend.tab.page === page && backend.backgroundTabs.length > 0) {
        void this.restorePreviousTab(s, backend);
      }
    });
    page.on('popup', (popup) => {
      // A background tab's popup stays in the background, but belongs to the
      // session: it is muted with it and closed by Stop.
      if (backend.tab.page !== page) {
        void this.adoptBackgroundPopup(s, backend, popup);
        return;
      }
      void this.followPopup(s, backend, popup).catch((err) => {
        log.warn('Could not follow popup', {
          namespace: NS,
          sessionId: s.sessionId,
          error: String(err),
        });
      });
    });
  }

  /** Track a popup opened by a background tab, so it is closed with the session. */
  private async adoptBackgroundPopup(
    s: BrowserSession,
    backend: PlaywrightBackend,
    popup: Page,
  ): Promise<void> {
    backend.backgroundTabs.push({ page: popup, targetId: '', ephemeralContext: null });
    log.info('Session adopted a background popup', { namespace: NS, sessionId: s.sessionId });
    await this.hook(s, backend, popup);
  }

  /** Keep one active tab per session: switch the session (and panel) to a popup. */
  private async followPopup(
    s: BrowserSession,
    backend: PlaywrightBackend,
    popup: Page,
  ): Promise<void> {
    const cdp = await popup.context().newCDPSession(popup);
    const info = await cdp.send('Target.getTargetInfo');
    await cdp.detach().catch(() => {});
    backend.backgroundTabs.push(backend.tab);
    backend.tab = { page: popup, targetId: info.targetInfo.targetId, ephemeralContext: null };
    s.refs.invalidate('navigation');
    this.deps.setUrl(s, popup.url());
    await this.hook(s, backend, popup);
    await this.deps.attachChromeSession(s, info.targetInfo.targetId);
    log.info('Session followed popup', { namespace: NS, sessionId: s.sessionId, url: s.url });
  }

  /**
   * The panel's CDP client disconnected: a popup that closed itself (OAuth
   * windows do) returns to the tab behind it. False when there is none.
   */
  returnsFromClosedTab(s: BrowserSession, backend: PlaywrightBackend): boolean {
    if (!backend.tab.page.isClosed() || backend.backgroundTabs.length === 0) return false;
    void this.restorePreviousTab(s, backend);
    return true;
  }

  /** The active tab closed: switch back to the most recent open background tab. */
  private async restorePreviousTab(s: BrowserSession, backend: PlaywrightBackend): Promise<void> {
    if (!backend.tab.page.isClosed()) return;
    let previous = backend.backgroundTabs.pop();
    while (previous && previous.page.isClosed()) previous = backend.backgroundTabs.pop();
    if (!previous) {
      this.deps.closeAndLog(s.sessionId, 'error');
      return;
    }
    backend.tab = previous;
    this.deps.setUrl(s, previous.page.url());
    s.refs.invalidate('navigation');
    try {
      await this.deps.attachChromeSession(s, previous.targetId);
      log.info('Session returned to previous tab', { namespace: NS, sessionId: s.sessionId });
    } catch (err) {
      log.warn('Could not return to previous tab', {
        namespace: NS,
        sessionId: s.sessionId,
        error: String(err),
      });
      this.deps.closeAndLog(s.sessionId, 'error');
    }
  }
}
