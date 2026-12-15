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
 * session manager. Until it exists, the session manager refuses to open a
 * session on `agent-browser` instead of quietly using Playwright.
 */

import { err, ok, type Result } from 'neverthrow';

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

/**
 * Throws a `browser-unavailable` error when this runner is set to an engine
 * whose sessions this build does not provide yet: a session must never fall
 * back to Playwright when the member asked for the other engine.
 */
export function assertPlaywrightSessions(): void {
  const kind = browserEngineKind();
  if (kind === 'playwright') return;
  throw new Error(
    `browser-unavailable: this runner is set to FUNNY_BROWSER_ENGINE=${kind}, whose sessions are not available in this build yet. Unset it or set it to playwright and restart the runner.`,
  );
}

/** Forget the selection (tests). */
export function resetBrowserEngine(): void {
  selected = null;
}
