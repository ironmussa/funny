/**
 * Popups on the agent-browser engine from the browser's tab events
 * (openspec `agent-browser-engine`, 5.6 and 7.4): the same rules whether the
 * events come from the engine's own Chrome or, in the embedded mode, from
 * the desktop app's relay, which names a popup's opener.
 */
import { describe, expect, test, vi, mock } from 'bun:test';

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { waitFor } from '@funny/test-kit';
import { okAsync } from 'neverthrow';

import { CdpPopups } from '../../services/browser-session/cdp-pages.js';
import type { BrowserSession } from '../../services/browser-session/session-record.js';
import { buildBrowserSession, stubChromeSession } from '../helpers/builders-agents.js';

function embeddedSession(): BrowserSession {
  return buildBrowserSession({
    sessionId: 'thread:t1',
    threadId: 't1',
    chromeSession: stubChromeSession({ execute: vi.fn(async () => 'https://a.test/after') }),
    backend: {
      kind: 'agent-browser',
      session: {
        sessionId: 'thread:t1',
        userId: 'u1',
        threadId: 't1',
        url: 'https://a.test/',
        persistent: true,
        daemon: 's1',
        user: { userId: 'u1' },
        flags: [],
        readOnly: false,
        targetId: 'OPENER',
        backgroundTargets: [],
        cdpUrl: 'ws://127.0.0.1:1/tok/profile/k/devtools/browser',
        mode: 'embedded',
        desktopInstanceId: 'app-1',
        panelAttached: true,
        lastHeartbeat: 0,
        lastAgentActivity: 0,
        lastUserActivity: 0,
      },
    },
  });
}

function setup(s: BrowserSession) {
  const switchTab = vi.fn((_u: string, _id: string, targetId: string) => {
    if (s.backend.kind === 'agent-browser') s.backend.session.targetId = targetId;
    return okAsync(undefined);
  });
  const attachChromeSession = vi.fn(async () => {});
  const setUrl = vi.fn((session: BrowserSession, url: string) => {
    session.url = url;
  });
  const closeAndLog = vi.fn();
  const popups = new CdpPopups({
    sessionsOf: () => [s],
    switchTab,
    attachChromeSession,
    setUrl,
    closeAndLog,
  });
  return { popups, switchTab, attachChromeSession, setUrl, closeAndLog };
}

const tabsOf = (s: BrowserSession) =>
  s.backend.kind === 'agent-browser' ? s.backend.session : null;

describe('CdpPopups', () => {
  test("a popup of the session's tab becomes its tab, for the daemon and the panel", async () => {
    const s = embeddedSession();
    const { popups, switchTab, attachChromeSession } = setup(s);
    popups.handle('u1', { kind: 'created', targetId: 'POPUP', openerId: 'OPENER', url: '' });
    await waitFor(() => expect(attachChromeSession).toHaveBeenCalledWith(s, 'POPUP'));
    expect(switchTab).toHaveBeenCalledWith('u1', 'thread:t1', 'POPUP');
    expect(tabsOf(s)).toMatchObject({ targetId: 'POPUP', backgroundTargets: ['OPENER'] });
    expect(s.url).toBe('https://a.test/after');
  });

  test('a tab with no opener, or of another opener, is left alone', () => {
    const s = embeddedSession();
    const { popups, switchTab } = setup(s);
    popups.handle('u1', { kind: 'created', targetId: 'X', url: '' });
    popups.handle('u1', { kind: 'created', targetId: 'Y', openerId: 'ELSEWHERE', url: '' });
    expect(switchTab).not.toHaveBeenCalled();
    expect(tabsOf(s)?.backgroundTargets).toEqual([]);
  });

  test('a popup that closes returns the session to the tab that opened it', async () => {
    const s = embeddedSession();
    const { popups, switchTab, attachChromeSession } = setup(s);
    popups.handle('u1', { kind: 'created', targetId: 'POPUP', openerId: 'OPENER', url: '' });
    await waitFor(() => expect(attachChromeSession).toHaveBeenCalledTimes(1));
    popups.handle('u1', { kind: 'destroyed', targetId: 'POPUP' });
    await waitFor(() => expect(attachChromeSession).toHaveBeenCalledWith(s, 'OPENER'));
    expect(switchTab).toHaveBeenLastCalledWith('u1', 'thread:t1', 'OPENER');
    expect(tabsOf(s)).toMatchObject({ targetId: 'OPENER', backgroundTargets: [] });
  });

  test("a background tab's popup joins the background and leaves it when it closes", () => {
    const s = embeddedSession();
    tabsOf(s)!.backgroundTargets.push('BEHIND');
    const { popups, switchTab } = setup(s);
    popups.handle('u1', { kind: 'created', targetId: 'P2', openerId: 'BEHIND', url: '' });
    expect(tabsOf(s)?.backgroundTargets).toEqual(['BEHIND', 'P2']);
    popups.handle('u1', { kind: 'destroyed', targetId: 'P2' });
    expect(tabsOf(s)?.backgroundTargets).toEqual(['BEHIND']);
    expect(switchTab).not.toHaveBeenCalled();
  });
});
