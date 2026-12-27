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
  /** Maximum frames per second acknowledged to Chrome's screencast. */
  maxFps: number;
}

export const BROWSER_STREAM_PROFILES: Record<StreamQuality, BrowserStreamProfile> = {
  auto: { jpegQuality: 60, size: 'panel', everyNthFrame: 1, maxFps: 12 },
  high: { jpegQuality: 80, size: 'viewport', everyNthFrame: 1, maxFps: 20 },
  saver: { jpegQuality: 40, size: 'half-panel', everyNthFrame: 2, maxFps: 6 },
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

/**
 * The Device panel's Android screen: the device encoder's H.264 at the rate
 * the screen changes, or one JPEG capture after another when the device or the
 * browser has no video. A screen narrower than `maxWidth` is not enlarged.
 */
export interface DeviceStreamProfile {
  video: { maxWidth: number; bitsPerSecond: number };
  jpeg: { maxWidth: number; quality: number };
}

export const DEVICE_STREAM_PROFILES: Record<StreamQuality, DeviceStreamProfile> = {
  auto: {
    video: { maxWidth: 720, bitsPerSecond: 4_000_000 },
    jpeg: { maxWidth: 720, quality: 70 },
  },
  high: {
    video: { maxWidth: 1080, bitsPerSecond: 8_000_000 },
    jpeg: { maxWidth: 1080, quality: 85 },
  },
  saver: {
    video: { maxWidth: 480, bitsPerSecond: 1_500_000 },
    jpeg: { maxWidth: 480, quality: 50 },
  },
};
