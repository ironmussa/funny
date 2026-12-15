/**
 * @domain subdomain: Browser Automation
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * What the agent-browser engine learns from its pages over CDP (openspec
 * `agent-browser-engine`), where the Playwright engine has Playwright's page
 * events (`playwright-pages.ts`): navigation and dialogs from the panel's
 * `ChromeSession` (D4), and popups (task 5.6) from the browser's tab events: a tab the session's active tab opens
 * (`window.open`, `target=_blank`) becomes the session's tab, for the agent's
 * daemon and the panel alike, as the Playwright engine does
 * (`playwright-pages.ts`); a popup a background tab opens stays in the
 * background but belongs to the session; when the active tab closes, the
 * session returns to the most recent tab behind it.
 */

import type { BrowserTargetEvent, ChromeSession } from '@funny/core/chrome';
import type { BrowserSessionClosedReason } from '@funny/shared';
import type { ResultAsync } from 'neverthrow';

import { log } from '../../lib/logger.js';
import { isString } from '../../lib/value-guards.js';
import type { BrowserToolError } from '../browser-automation/browser-tools.js';
import type { AgentBrowserSession } from '../browser-engine/agent-browser-engine.js';
import {
  chromeOf,
  errorMessage,
  MAX_CONSOLE_ERRORS,
  NS,
  type BrowserSession,
} from './session-record.js';

/** Navigation and dialogs of a session's page, from the panel's CDP client. */
export function watchCdpPage(
  s: BrowserSession,
  cs: ChromeSession,
  deps: { setUrl(url: string): void; emitDialog(): void },
): void {
  cs.on('mainFrameNavigated', (url: string) => {
    if (s.chromeSession !== cs) return;
    deps.setUrl(url);
    s.refs.invalidate('navigation');
  });
  cs.on('dialog', (d: { type: string; message: string; defaultPrompt: string }) => {
    if (s.chromeSession !== cs) return;
    s.pendingDialog = {
      type: d.type,
      message: d.message,
      defaultValue: d.defaultPrompt,
      answer: (accept, promptText) => cs.handleDialog(accept, promptText),
    };
    deps.emitDialog();
    s.signals.emit('dialog');
  });
  // `browser_status` lists the latest page errors, as the Playwright engine's page listeners do.
  const remember = (message: string) => {
    s.consoleErrors.push(message.slice(0, 500));
    if (s.consoleErrors.length > MAX_CONSOLE_ERRORS) s.consoleErrors.shift();
  };
  cs.on('console', (entry: { level: string; text: string }) => {
    if (s.chromeSession === cs && entry.level === 'error') remember(entry.text);
  });
  cs.on('error', (error: { message: string }) => {
    if (s.chromeSession === cs) remember(error.message);
  });
  cs.on('dialogClosed', () => {
    // Answered elsewhere (agent-browser's `dialog` command, the page itself).
    if (s.chromeSession !== cs || !s.pendingDialog) return;
    s.pendingDialog = null;
    deps.emitDialog();
  });
}

export interface CdpPopupsDeps {
  sessionsOf(userId: string): Iterable<BrowserSession>;
  /** Make a tab the one the session's daemon acts on. */
  switchTab(
    userId: string,
    sessionId: string,
    targetId: string,
  ): ResultAsync<void, BrowserToolError>;
  attachChromeSession(s: BrowserSession, targetId: string): Promise<void>;
  setUrl(s: BrowserSession, url: string): void;
  closeAndLog(sessionId: string, reason: BrowserSessionClosedReason): void;
}

export class CdpPopups {
  constructor(private readonly deps: CdpPopupsDeps) {}

  handle(userId: string, event: BrowserTargetEvent): void {
    if (event.kind === 'created') this.created(userId, event.targetId, event.openerId, event.url);
    else this.destroyed(userId, event.targetId);
  }

  /** The user's agent-browser sessions with their tabs. */
  private *tabsOf(userId: string): Generator<[BrowserSession, AgentBrowserSession]> {
    for (const s of this.deps.sessionsOf(userId)) {
      if (s.backend.kind === 'agent-browser') yield [s, s.backend.session];
    }
  }

  private created(userId: string, targetId: string, openerId: string | undefined, url: string) {
    if (!openerId) return;
    for (const [s, tabs] of this.tabsOf(userId)) {
      if (tabs.targetId === openerId) {
        void this.follow(s, tabs, targetId, url);
        return;
      }
      if (tabs.backgroundTargets.includes(openerId)) {
        tabs.backgroundTargets.push(targetId);
        return;
      }
    }
  }

  private destroyed(userId: string, targetId: string) {
    for (const [s, tabs] of this.tabsOf(userId)) {
      if (tabs.targetId === targetId) {
        void this.returnFromClosed(s, tabs);
        return;
      }
      const index = tabs.backgroundTargets.indexOf(targetId);
      if (index >= 0) {
        tabs.backgroundTargets.splice(index, 1);
        return;
      }
    }
  }

  /** Keep one active tab per session: switch the agent's daemon and the panel to the popup. */
  private async follow(
    s: BrowserSession,
    tabs: AgentBrowserSession,
    popupId: string,
    url: string,
  ): Promise<void> {
    const opener = tabs.targetId;
    if (opener) tabs.backgroundTargets.push(opener);
    const switched = await this.deps.switchTab(s.userId, s.sessionId, popupId);
    if (switched.isErr()) {
      if (opener) tabs.backgroundTargets.pop();
      log.warn('Could not follow popup', {
        namespace: NS,
        sessionId: s.sessionId,
        error: switched.error.message,
      });
      return;
    }
    s.refs.invalidate('navigation');
    this.deps.setUrl(s, url);
    try {
      await this.deps.attachChromeSession(s, popupId);
      // The popup may have loaded before the panel client attached to it.
      const href = await chromeOf(s).execute('location.href');
      if (isString(href)) this.deps.setUrl(s, href);
      log.info('Session followed popup', { namespace: NS, sessionId: s.sessionId, url: s.url });
    } catch (err) {
      log.warn('Could not show the popup in the panel', {
        namespace: NS,
        sessionId: s.sessionId,
        error: errorMessage(err),
      });
    }
  }

  /** The active tab closed: return to the most recent tab behind it, or end the session. */
  private async returnFromClosed(s: BrowserSession, tabs: AgentBrowserSession): Promise<void> {
    const previous = tabs.backgroundTargets.pop();
    if (!previous) return; // The panel client's disconnect closes the session.
    // Set at once: the panel client's own disconnect handler attaches to the active tab.
    tabs.targetId = previous;
    s.refs.invalidate('navigation');
    const switched = await this.deps.switchTab(s.userId, s.sessionId, previous);
    if (switched.isErr()) {
      this.deps.closeAndLog(s.sessionId, 'error');
      return;
    }
    try {
      await this.deps.attachChromeSession(s, previous);
      const href = await chromeOf(s).execute('location.href');
      if (isString(href)) this.deps.setUrl(s, href);
      log.info('Session returned to previous tab', { namespace: NS, sessionId: s.sessionId });
    } catch (err) {
      log.warn('Could not return to previous tab', {
        namespace: NS,
        sessionId: s.sessionId,
        error: errorMessage(err),
      });
      this.deps.closeAndLog(s.sessionId, 'error');
    }
  }
}
