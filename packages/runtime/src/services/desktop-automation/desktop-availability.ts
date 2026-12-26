/**
 * @domain subdomain: Desktop Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * Can this runner give agents the `funny_desktop` tools? It can when
 * agent-desktop is installed and the runner runs inside a graphical session
 * (Linux needs DISPLAY or WAYLAND_DISPLAY; macOS and Windows always have one).
 * Whether a user's agents GET the tools is the user's own switch
 * (`desktopToolsEnabled` in their profile); this only says whether they can.
 */

import type { DesktopAvailability } from '@funny/shared';
import { okAsync, type ResultAsync } from 'neverthrow';

import { resolveDesktopBinary, runDesktop } from './desktop-cli.js';
import { statusDataSchema } from './desktop-schemas.js';
import { desktopStreamBackend } from './desktop-stream.js';

/** `agent-desktop status` should answer in well under a second. */
const STATUS_TIMEOUT_MS = 5_000;

/** True when the runner can reach a graphical session: the cheap check, no CLI run. */
function hasGraphicalSession(
  platform: string = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (platform !== 'linux') return true;
  return Boolean(env.WAYLAND_DISPLAY || env.DISPLAY);
}

/** True when the desktop tools can be offered at all: binary present and a graphical session. */
export function canOfferDesktopTools(): boolean {
  return resolveDesktopBinary() !== null && hasGraphicalSession();
}

/**
 * The full answer for the Preferences screen: also runs `agent-desktop status`
 * to report its version and whether the accessibility bus answered. Never
 * fails: a CLI error reads as unavailable.
 */
export function checkDesktopAvailability(): ResultAsync<DesktopAvailability, never> {
  const answer = (
    fields: Pick<DesktopAvailability, 'available' | 'reason'>,
    version?: string,
  ): DesktopAvailability => {
    const result: DesktopAvailability = {
      platform: process.platform,
      liveView: desktopStreamBackend() !== null,
      ...fields,
    };
    const session = process.env.XDG_SESSION_TYPE;
    if (session) result.session = session;
    if (version) result.version = version;
    return result;
  };
  if (!resolveDesktopBinary()) {
    return okAsync(answer({ available: false, reason: 'not-installed' }));
  }
  if (!hasGraphicalSession()) {
    return okAsync(answer({ available: false, reason: 'no-graphical-session' }));
  }
  return runDesktop(['status'], statusDataSchema, { timeoutMs: STATUS_TIMEOUT_MS })
    .map((status) =>
      status.supported_surfaces?.length === 0
        ? answer({ available: false, reason: 'no-accessibility' }, status.version)
        : answer({ available: true }, status.version),
    )
    .orElse(() =>
      okAsync<DesktopAvailability, never>(answer({ available: false, reason: 'no-accessibility' })),
    );
}
