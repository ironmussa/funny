/**
 * @domain subdomain: Desktop Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 *
 * A live desktop stream frame (`desktop-session:stream`) arrives from the
 * runner with its bytes inline (base64).
 *
 * - Video frames (`h264`) travel to the browser as native Socket.IO binary
 *   `Buffer` attachments through `video-stream-frames.ts`.
 * - Normal JPEG frames (up to `MAX_INLINE_DESKTOP_JPEG_BYTES`) also travel
 *   inline as Socket.IO binary `Buffer` attachments, skipping SHA-256 hashing,
 *   resource-store retention and an extra HTTP GET round-trip. Oversized JPEG
 *   frames fall back to `/api/browser-v1/resources/<id>`.
 */
import { z } from 'zod';

import type { BrowserEvent } from './runner-ports.js';
import { browserV1ResourceStore } from './socketio/browser-v1-resource-store.js';
import { relayedFrameHeader, relayedVideoFrame, streamFrameHeader } from './video-stream-frames.js';

/** A desktop frame larger than this is dropped (960 px JPEGs are ~50 KB). */
const MAX_DESKTOP_FRAME_BYTES = 2 * 1024 * 1024;
/** JPEG frames up to this size travel inline as a Socket.IO binary attachment. */
const MAX_INLINE_DESKTOP_JPEG_BYTES = 1_500_000;

type Store = Pick<typeof browserV1ResourceStore, 'put'>;

/** A stream frame as the runner sends it (its bytes inline, base64). */
const runnerFrameSchema = z.object({
  ...streamFrameHeader,
  codec: z.enum(['jpeg', 'h264']).default('jpeg'),
  data: z.string().min(1),
  /** A sandbox's own thread, checked by the events handler; absent: the user's computer. */
  threadId: z.string().min(1).optional(),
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
  const origin = data.threadId ? { threadId: data.threadId } : {};
  if (data.codec === 'h264') {
    const frame = relayedVideoFrame(event.data);
    return (
      frame && {
        type: 'desktop-session:stream',
        threadId: '',
        data: { ...frame, ...origin, codec: 'h264' },
      }
    );
  }
  const bytes = Buffer.from(data.data, 'base64');
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_DESKTOP_FRAME_BYTES) return null;
  if (bytes.byteLength <= MAX_INLINE_DESKTOP_JPEG_BYTES) {
    return {
      type: 'desktop-session:stream',
      threadId: '',
      data: {
        ...relayedFrameHeader(data),
        ...origin,
        codec: 'jpeg',
        data: bytes,
      },
    };
  }
  const resource = store.put(userId, bytes, 'image/jpeg');
  if (!resource) return null;
  return {
    type: 'desktop-session:stream',
    threadId: '',
    data: {
      ...relayedFrameHeader(data),
      ...origin,
      codec: 'jpeg',
      url: `/api/browser-v1/resources/${resource.id}`,
    },
  };
}
