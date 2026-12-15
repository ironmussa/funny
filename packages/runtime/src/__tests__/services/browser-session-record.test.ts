/**
 * Who controls a new browser session: whoever opened it. A tab the user opens
 * from the panel (even a thread's tab) is the user's until they hand it to the
 * agent; only a tab the agent opened starts under the agent.
 */

import { describe, expect, test } from 'bun:test';

import { newSessionRecord } from '../../services/browser-session/session-record.js';
import { buildBrowserTab, fakeBrowserHost } from '../helpers/builders-agents.js';

function record(origin: 'panel' | 'agent', threadId: string | null) {
  return newSessionRecord({
    sessionId: threadId ? `thread:${threadId}` : 'panel-1',
    userId: 'u1',
    threadId,
    profile: 'persistent',
    url: 'https://example.com',
    backend: {
      kind: 'playwright',
      host: fakeBrowserHost({ port: 9300 }),
      tab: buildBrowserTab(),
      backgroundTabs: [],
    },
    origin,
  });
}

describe('newSessionRecord controller', () => {
  test('a thread tab the user opened from the panel is controlled by the user', () => {
    expect(record('panel', 't1').controller).toBe('user');
  });

  test('a panel-only tab is controlled by the user', () => {
    expect(record('panel', null).controller).toBe('user');
  });

  test('a tab the agent opened is controlled by the agent', () => {
    expect(record('agent', 't1').controller).toBe('agent');
  });
});
