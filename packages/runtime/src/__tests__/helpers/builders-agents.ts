/**
 * Test helpers for the agent lifecycle, runner and browser-automation tests.
 */

import { expect, vi } from 'bun:test';
import { EventEmitter } from 'node:events';

import type { IAgentProcess } from '@funny/core/agents';
import { ChromeSession } from '@funny/core/chrome';

import type { AgentMcpServerEntry } from '../../services/agent-startup/load-mcp-servers.js';
import { RefGenerations } from '../../services/browser-automation/snapshot-refs.js';
import type { AgentBrowserSession } from '../../services/browser-engine/agent-browser-engine.js';
import type { BrowserSession } from '../../services/browser-session-manager.js';
import { DownloadRecords } from '../../services/browser-session/downloads.js';

/**
 * An agent process that never spawns anything. `threadId` only labels it in
 * assertions; `exited` can be set to model a process that already died.
 */
export class FakeAgentProcess extends EventEmitter implements IAgentProcess {
  exited: boolean;

  constructor(
    readonly threadId = 'thread-1',
    opts: { exited?: boolean } = {},
  ) {
    super();
    this.exited = opts.exited ?? false;
  }

  start(): void {}

  async kill(): Promise<void> {
    this.exited = true;
  }
}

/**
 * Replaces methods (or public fields) of a real instance with test doubles.
 * `Partial<T>` checks each replacement against the real member's type, so the
 * result is still a genuine `T` (class identity, private state) whose chosen
 * members are mocks.
 */
export function stubMethods<T extends object>(target: T, members: Partial<T>): T {
  return Object.assign(target, members);
}

/** Asserts `value` is neither `undefined` nor `null` and narrows it. */
export function expectDefined<T>(value: T | null | undefined): T {
  expect(value).toBeDefined();
  expect(value).not.toBeNull();
  if (value === undefined || value === null) throw new Error('expected a value');
  return value;
}

/** funny's own MCP servers are loopback HTTP entries with a bearer header. */
export function expectHttpMcpEntry(entry: AgentMcpServerEntry | undefined): {
  url: string;
  headers: Record<string, string>;
} {
  const defined = expectDefined(entry);
  if (!('url' in defined) || !defined.url || !('headers' in defined) || !defined.headers) {
    throw new Error('expected an HTTP MCP server entry');
  }
  return { url: defined.url, headers: defined.headers };
}

// ── Browser automation ─────────────────────────────────────────

/** An agent-browser engine record of a headless session, with `overrides`. */
export function buildAgentBrowserSession(
  overrides: Partial<AgentBrowserSession> = {},
): AgentBrowserSession {
  return {
    sessionId: 'panel-1',
    userId: 'u1',
    threadId: null,
    url: 'about:blank',
    persistent: true,
    daemon: 's1',
    user: { userId: 'u1' },
    flags: [],
    attachTo: null,
    readOnly: false,
    targetId: 't',
    backgroundTargets: [],
    cdpUrl: 'ws://127.0.0.1:9300/devtools/browser/b',
    mode: 'headless',
    desktopInstanceId: null,
    panelAttached: true,
    lastHeartbeat: 0,
    lastAgentActivity: 0,
    lastUserActivity: 0,
    agentRunSeenAt: 0,
    ...overrides,
  };
}

/** A real (never connected) `ChromeSession` whose chosen members are test doubles. */
export function stubChromeSession(members: Partial<ChromeSession> = {}): ChromeSession {
  return stubMethods(new ChromeSession(), members);
}

/**
 * A panel-owned browser session with every required field defaulted; its tab
 * is a headless agent-browser session (`buildAgentBrowserSession`).
 */
export function buildBrowserSession(overrides: Partial<BrowserSession> = {}): BrowserSession {
  return {
    sessionId: 'panel-1',
    userId: 'u1',
    threadId: null,
    owner: 'panel',
    profile: 'persistent',
    url: 'about:blank',
    backend: { session: buildAgentBrowserSession() },
    chromeSession: stubChromeSession({ disconnect: vi.fn(async () => {}) }),
    windowInsets: null,
    viewport: { width: 1920, height: 1080 },
    lastHeartbeat: 0,
    panelAttached: true,
    lastAgentActivity: 0,
    lastUserActivity: 0,
    agentRunSeenAt: 0,
    userHeldSince: 0,
    returnedControl: null,
    takeoverRequest: null,
    controller: 'agent',
    audioMuted: false,
    refs: new RefGenerations(),
    pendingDialog: null,
    recorder: null,
    stream: { quality: 'auto', display: null },
    screencastPlan: null,
    signals: new EventEmitter(),
    consoleErrors: [],
    downloads: new DownloadRecords(),
    queue: Promise.resolve(),
    ...overrides,
  };
}
