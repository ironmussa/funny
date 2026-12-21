/**
 * @domain subdomain: Live Streams
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: domain
 *
 * What each stream quality (`@funny/shared/stream-quality`) means for each of
 * the three live pictures a runner sends: the Browser panel's page, the Desktop
 * panel's screen and the Device panel's Android screen. This table is the one
 * place to tune their compression; the services read it and hold no numbers of
 * their own.
 *
 * A panel sends its chosen level with the request that starts or renews its
 * stream, and a running stream starts again when the level changes what it
 * should send.
 */
import type { StreamQuality } from '@funny/shared';

/** The Browser panel's page: JPEG frames of Chrome's screencast. */
export interface BrowserStreamProfile {
  /** JPEG quality, 0 to 100. */
  jpegQuality: number;
  /** The frame's size: the panel's on screen, half of that, or the whole page viewport. */
  size: 'panel' | 'half-panel' | 'viewport';
  /** Chrome sends one frame of every this many it paints. */
  everyNthFrame: number;
}

export const BROWSER_STREAM_PROFILES: Record<StreamQuality, BrowserStreamProfile> = {
  auto: { jpegQuality: 60, size: 'panel', everyNthFrame: 1 },
  high: { jpegQuality: 80, size: 'viewport', everyNthFrame: 1 },
  saver: { jpegQuality: 40, size: 'half-panel', everyNthFrame: 2 },
};

/**
 * The Desktop panel's screen: H.264 at constant quality under a bitrate
 * ceiling (a still screen costs almost nothing), or JPEG frames when the
 * runner has no encoder or the browser cannot decode video.
 *
 * `auto` is low on purpose: the agent acts through the accessibility tree, so
 * the screen changes in steps, not as motion. `high` is for a person working on
 * the desktop from elsewhere.
 */
export interface DesktopStreamProfile {
  video: { fps: number; width: number; maxKbps: number };
  jpeg: { fps: number; width: number; quality: number };
}

export const DESKTOP_STREAM_PROFILES: Record<StreamQuality, DesktopStreamProfile> = {
  auto: {
    video: { fps: 5, width: 1280, maxKbps: 2500 },
    jpeg: { fps: 4, width: 960, quality: 50 },
  },
  high: {
    video: { fps: 30, width: 1920, maxKbps: 8000 },
    jpeg: { fps: 10, width: 1280, quality: 70 },
  },
  saver: {
    video: { fps: 3, width: 960, maxKbps: 800 },
    jpeg: { fps: 2, width: 800, quality: 35 },
  },
};
