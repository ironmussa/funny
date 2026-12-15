/**
 * @domain subdomain: Browser Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: domain
 *
 * What the browser session manager needs from the browser engine (openspec
 * `agent-browser-engine`, D9): sessions opened, closed and closed per thread.
 * The engine is agent-browser (`agent-browser-engine.ts`); the Playwright
 * engine it replaced was removed (task 8.3).
 */

import type { BrowserSessionClosedReason } from '@funny/shared';
import type { ResultAsync } from 'neverthrow';

import type { BrowserToolError } from '../browser-automation/browser-tools.js';

/** A session as the engine's callers see it: who owns it and what it is bound to. */
export interface BrowserEngineSession {
  sessionId: string;
  userId: string;
  threadId: string | null;
  url: string;
  /** Keeps logins: a tab of the user's persistent profile. */
  persistent: boolean;
}

export interface OpenEngineSessionOptions {
  threadId: string | null;
  url: string;
  /** No persistent profile: its own browser, closed with the session. */
  ephemeral?: boolean;
  /** A read-only thread's session: downloads and uploads refused (D7). */
  readOnly?: boolean;
  origin: 'panel' | 'agent';
}

export type EngineCloseReason = 'closed' | 'idle' | 'thread-closed' | 'shutdown' | 'error';

/** What an engine provides for browser sessions (D9). */
export interface BrowserEngine {
  open(
    userId: string,
    sessionId: string,
    options: OpenEngineSessionOptions,
  ): ResultAsync<BrowserEngineSession, BrowserToolError>;
  close(userId: string, sessionId: string, reason: EngineCloseReason): Promise<void>;
  closeForThread(userId: string, threadId: string): Promise<void>;
  closeAll(): Promise<void>;
}

/** The engine's close reason for a session closed for `reason` (the panel's vocabulary). */
export function engineCloseReason(reason: BrowserSessionClosedReason): EngineCloseReason {
  if (reason === 'idle') return 'idle';
  if (reason === 'runner_shutdown') return 'shutdown';
  if (reason === 'thread_deleted') return 'thread-closed';
  if (reason === 'error') return 'error';
  return 'closed';
}
