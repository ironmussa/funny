/**
 * @domain subdomain: Browser Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Which browser engine this runner uses (openspec `agent-browser-engine`, D9):
 * `FUNNY_BROWSER_ENGINE=playwright|agent-browser`, `playwright` while the
 * agent-browser engine is rolled out. Read once at the runner's start; an
 * unknown value stops the runner with a clear message rather than picking an
 * engine the member did not ask for.
 *
 * The seam between engines is the browser SESSION, not the host: a session of
 * the Playwright engine holds a Playwright page, so the agent-browser engine
 * is a second implementation of what the tools, the panel routes and the
 * thread lifecycle need from a session, not a different host under the same
 * session manager.
 */

import type { BrowserSessionClosedReason } from '@funny/shared';
import { err, ok, type Result, type ResultAsync } from 'neverthrow';

import type { BrowserToolError } from '../browser-automation/browser-tools.js';

const BROWSER_ENGINES = ['playwright', 'agent-browser'] as const;
export type BrowserEngineKind = (typeof BROWSER_ENGINES)[number];
const DEFAULT_BROWSER_ENGINE: BrowserEngineKind = 'playwright';

function isBrowserEngineKind(value: string): value is BrowserEngineKind {
  return BROWSER_ENGINES.some((engine) => engine === value);
}

/** The engine `env` asks for; unset or empty means the default. */
export function parseBrowserEngine(
  env: Record<string, string | undefined> = process.env,
): Result<BrowserEngineKind, string> {
  const raw = env.FUNNY_BROWSER_ENGINE?.trim();
  if (!raw) return ok(DEFAULT_BROWSER_ENGINE);
  if (isBrowserEngineKind(raw)) return ok(raw);
  return err(
    `FUNNY_BROWSER_ENGINE="${raw}" is not a browser engine. Use one of: ${BROWSER_ENGINES.join(', ')} (default ${DEFAULT_BROWSER_ENGINE}).`,
  );
}

let selected: BrowserEngineKind | null = null;

/**
 * The engine of this runner. Call `selectBrowserEngine()` at start; before
 * that (tests, scripts) the environment is read on first use.
 */
export function browserEngineKind(): BrowserEngineKind {
  if (selected) return selected;
  selected = parseBrowserEngine().unwrapOr(DEFAULT_BROWSER_ENGINE);
  return selected;
}

/** Read `FUNNY_BROWSER_ENGINE` once at the runner's start; an unknown value is an error. */
export function selectBrowserEngine(
  env: Record<string, string | undefined> = process.env,
): Result<BrowserEngineKind, string> {
  return parseBrowserEngine(env).map((kind) => {
    selected = kind;
    return kind;
  });
}

/** Forget the selection (tests). */
export function resetBrowserEngine(): void {
  selected = null;
}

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

/**
 * What an engine provides for browser sessions (D9). Task groups 4 and 5 add
 * the stream attach and the tool operations as they are ported.
 */
export interface BrowserEngine {
  readonly kind: BrowserEngineKind;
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
