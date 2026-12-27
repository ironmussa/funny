/**
 * @domain subdomain: Live Streams
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 *
 * A video frame of a live stream (the Desktop panel's screen, the Device
 * panel's Android screen) arrives from the runner as one H.264 access unit
 * (base64) and goes on to the runner owner's browsers as a native Socket.IO
 * binary `Buffer` attachment: ~33% less wire overhead and no `atob()` per
 * frame in the browser.
 *
 * This is the one check both streams' frames pass: only the declared fields
 * travel, and a frame no encoder sends (empty, too large, or malformed) is
 * dropped. The browser then waits for the next keyframe, or asks for one.
 */
import { z } from 'zod';

import type { BrowserEvent } from './runner-ports.js';

/** A video frame larger than this is dropped (a 1080 px keyframe is a few hundred kilobytes). */
const MAX_VIDEO_FRAME_BYTES = 1024 * 1024;

/** What every stream frame says of itself, video or JPEG: its place, its size and its time. */
export const streamFrameHeader = {
  seq: z.number().finite().default(0),
  width: z.number().finite().default(0),
  height: z.number().finite().default(0),
  at: z.number().finite().default(0),
};

/** A frame's header as it goes on to the browser: whole numbers only. */
export function relayedFrameHeader(frame: StreamFrameHeader): StreamFrameHeader {
  return {
    seq: Math.round(frame.seq),
    width: Math.round(frame.width),
    height: Math.round(frame.height),
    at: Math.round(frame.at),
  };
}

const videoFrameSchema = z.object({
  ...streamFrameHeader,
  key: z.boolean().default(false),
  // Base64 is 4 characters per 3 bytes.
  data: z
    .string()
    .min(1)
    .max(Math.ceil(MAX_VIDEO_FRAME_BYTES / 3) * 4),
});

interface StreamFrameHeader {
  seq: number;
  width: number;
  height: number;
  at: number;
}

/** A video frame as it goes on to the browser (Socket.IO sends `Buffer` as a binary attachment). */
interface RelayedVideoFrame extends StreamFrameHeader {
  key: boolean;
  data: Buffer;
}

/** The frame to send on, with only its declared fields, or null when it must be dropped. */
export function relayedVideoFrame(data: BrowserEvent['data']): RelayedVideoFrame | null {
  const parsed = videoFrameSchema.safeParse(data);
  if (!parsed.success) return null;
  const frame = parsed.data;
  // Socket.IO's Bun server parser sends `Buffer` as a binary attachment (plain Uint8Array would serialize as JSON).
  const bytes = Buffer.from(frame.data, 'base64');
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_VIDEO_FRAME_BYTES) return null;
  return { ...relayedFrameHeader(frame), key: frame.key, data: bytes };
}
