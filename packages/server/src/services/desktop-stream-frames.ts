/**
 * @domain subdomain: Desktop Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 *
 * A live desktop stream frame (`desktop-session:stream`) arrives from the
 * runner with its bytes inline.
 *
 * A video frame (H.264) goes on to the browser inline: its decoder needs every
 * frame in order, and a frame is a few kilobytes. A JPEG's bytes never travel
 * in the event: the server keeps them as a short-lived resource of the
 * runner's user (the same store and route as the browser panel's frames, with
 * their own rate limit) and sends a reference the panel fetches, skipping
 * frames it fell behind on.
 */
import { z } from 'zod';

import type { BrowserEvent } from './runner-ports.js';
import { browserV1ResourceStore } from './socketio/browser-v1-resource-store.js';

/** A desktop frame larger than this is dropped (960 px JPEGs are ~50 KB). */
const MAX_DESKTOP_FRAME_BYTES = 2 * 1024 * 1024;

/** A video frame larger than this is dropped; the browser recovers at the next keyframe. */
const MAX_VIDEO_FRAME_BYTES = 1024 * 1024;

type Store = Pick<typeof browserV1ResourceStore, 'put'>;

/** A stream frame as the runner sends it (its bytes inline, base64). */
const runnerFrameSchema = z.object({
  seq: z.number().finite().default(0),
  width: z.number().finite().default(0),
  height: z.number().finite().default(0),
  at: z.number().finite().default(0),
  codec: z.enum(['jpeg', 'h264']).default('jpeg'),
  key: z.boolean().default(false),
  data: z.string().min(1),
});

/**
 * The event to send the user's browsers for a stream frame, or null when it
 * must be dropped (no bytes, too large, or the resource budget is spent).
 */
export function desktopStreamPublication(
  userId: string,
  event: BrowserEvent,
  store: Store = browserV1ResourceStore,
): BrowserEvent | null {
  const parsed = runnerFrameSchema.safeParse(event.data);
  if (!parsed.success) return null;
  const data = parsed.data;
  if (data.codec === 'h264') {
    // Base64 is 4 characters per 3 bytes.
    if (data.data.length > Math.ceil(MAX_VIDEO_FRAME_BYTES / 3) * 4) return null;
    return {
      type: 'desktop-session:stream',
      threadId: '',
      data: {
        seq: Math.round(data.seq),
        width: Math.round(data.width),
        height: Math.round(data.height),
        at: Math.round(data.at),
        codec: 'h264',
        key: data.key,
        data: data.data,
      },
    };
  }
  const bytes = Buffer.from(data.data, 'base64');
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_DESKTOP_FRAME_BYTES) return null;
  const resource = store.put(userId, bytes, 'image/jpeg');
  if (!resource) return null;
  return {
    type: 'desktop-session:stream',
    threadId: '',
    data: {
      seq: Math.round(data.seq),
      width: Math.round(data.width),
      height: Math.round(data.height),
      at: Math.round(data.at),
      codec: 'jpeg',
      url: `/api/browser-v1/resources/${resource.id}`,
    },
  };
}
