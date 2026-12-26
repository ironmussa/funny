/**
 * Whether a runner can give agents the `funny_desktop` tools: answered by the
 * runner (`GET /api/desktop/availability`) and shown next to the Preferences
 * switch, so a user who turns the tools on sees why nothing happens.
 */
export type DesktopUnavailableReason =
  /** agent-desktop is not installed (nor `FUNNY_AGENT_DESKTOP_BIN` set). */
  | 'not-installed'
  /** The runner is not inside a graphical session (no DISPLAY / WAYLAND_DISPLAY). */
  | 'no-graphical-session'
  /** agent-desktop answered, but the accessibility bus exposed no surface. */
  | 'no-accessibility';

export interface DesktopAvailability {
  available: boolean;
  reason?: DesktopUnavailableReason;
  /** `linux`, `darwin` or `win32`. */
  platform: string;
  /** `wayland` / `x11` on Linux, when the session says. */
  session?: string;
  /** agent-desktop's version, when it answered. */
  version?: string;
  /** Whether the Desktop panel can show this screen live (Linux only); absent from an older runner. */
  liveView?: boolean;
}

/**
 * How long the thread that acted on a user's desktop last keeps it: another
 * thread's `funny_desktop` calls answer `desktop-busy` meanwhile. The runner
 * enforces it.
 */
export const DESKTOP_HOLD_MS = 2 * 60_000;
