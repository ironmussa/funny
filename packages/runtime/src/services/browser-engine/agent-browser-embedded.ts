/**
 * @domain subdomain: Browser Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * The embedded mode of the agent-browser engine (openspec
 * `agent-browser-engine`, D12): when the funny desktop app on this machine
 * offers its embedded browser, a user's persistent sessions are tabs of the
 * app, reached through the app's loopback relay at the user's own profile
 * (`embeddedProfileEndpoint`), which lists only that user's tabs. The app is
 * found with `probeDesktopRelay`; without it, the answer says why, so the
 * headless fallback is never silent (`browserHostNote`).
 */

import { z } from 'zod';

import { embeddedProfileEndpoint, probeDesktopRelay } from '../browser-automation/desktop-relay.js';

/** The desktop app's browser for one funny user. */
export interface EmbeddedBrowser {
  /** Browser-level DevTools URL of the user's profile on the relay (`attachTo`, watchers, closeTarget). */
  browserUrl: string;
  /** The desktop app instance, so the panel of that app shows the tab natively. */
  instanceId: string;
  /** The relay's HTTP endpoint of the user's profile (`/clear-profile`). */
  profileEndpoint: string;
}

export type EmbeddedBrowserLookup = EmbeddedBrowser | { reason: string };

const versionSchema = z.object({ webSocketDebuggerUrl: z.string().startsWith('ws://') });

/** The desktop app's browser for `userId`, or why there is none. Never throws. */
export async function resolveEmbeddedBrowser(userId: string): Promise<EmbeddedBrowserLookup> {
  const probe = await probeDesktopRelay();
  if (!probe.target) return { reason: probe.reason };
  const profile = embeddedProfileEndpoint(probe.target.endpoint, userId);
  try {
    const res = await fetch(`${profile}/json/version`, { signal: AbortSignal.timeout(3_000) });
    const parsed = versionSchema.safeParse(await res.json());
    if (!parsed.success) return { reason: "the desktop app's relay gave no browser address" };
    return {
      browserUrl: parsed.data.webSocketDebuggerUrl,
      instanceId: probe.target.instanceId,
      profileEndpoint: profile,
    };
  } catch (cause) {
    return {
      reason: `the desktop app's relay did not answer (${cause instanceof Error ? cause.message : String(cause)})`,
    };
  }
}

/** Clear the user's profile in the desktop app (logins, cookies, storage). Best effort. */
export async function clearEmbeddedProfile(profileEndpoint: string): Promise<void> {
  await fetch(`${profileEndpoint}/clear-profile`, {
    method: 'POST',
    signal: AbortSignal.timeout(5_000),
  }).catch(() => {});
}

/** The line that tells the agent the browser is headless Chrome, and why. */
function headlessFallbackNote(reason: string): string {
  return `This was the runner's headless Chrome, not the funny desktop app's browser panel: ${reason}.`;
}

/** Which browser the session is in: the desktop app's panel, or headless Chrome and why. */
export function browserHostNote(
  hostKind: 'embedded' | 'headless',
  headlessReason: string | null,
): string {
  if (hostKind === 'embedded') return "Browser: the funny desktop app's browser panel.";
  return headlessReason
    ? `Browser: headless Chrome on the runner. ${headlessFallbackNote(headlessReason)}`
    : 'Browser: headless Chrome on the runner.';
}
