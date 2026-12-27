import type { WSDesktopStreamFrameData } from '@funny/shared';

import { createClientLogger } from '@/lib/client-logger';
import { createLatestFrameFetcher, FrameFetchError } from '@/lib/realtime/latest-frame-fetcher';
import { createWebCodecsStreamVideo } from '@/lib/realtime/stream-video';
import { isDesktopShown, useDesktopPanelStore } from '@/stores/desktop-panel-store';

/**
 * Video frames of the live desktop stream go to the decoder
 * (stream-video.ts). Normal JPEG frames arrive inline as binary Socket.IO
 * attachments and turn straight into an object URL; oversized JPEGs fall back
 * to a resource URL (`desktop-session:stream` with a `url`) where at most one
 * fetch runs at a time and only the newest reference waits behind it.
 */

const log = createClientLogger('desktop-stream');

/** The decoder of this tab's live desktop video. */
export const desktopStreamVideo = createWebCodecsStreamVideo({
  onSize: (size) => useDesktopPanelStore.getState().applyStreamVideo(size),
});
const RESOURCE_PREFIX = '/api/browser-v1/resources/';
/** Metadata of references not fetched yet; skipped ones fall off the oldest end. */
const MAX_WAITING = 8;

type FrameMeta = Pick<WSDesktopStreamFrameData, 'seq' | 'width' | 'height' | 'at' | 'threadId'>;

const metaByUrl = new Map<string, FrameMeta>();
const metaBySrc = new Map<string, FrameMeta>();

const fetcher = createLatestFrameFetcher({
  fetch: async (url) => {
    const meta = metaByUrl.get(url);
    const response = await fetch(url, { credentials: 'include', cache: 'no-store' });
    // The metadata stays for a refused frame, which may be asked for again.
    if (!response.ok) throw new FrameFetchError(response.status);
    metaByUrl.delete(url);
    const src = URL.createObjectURL(await response.blob());
    if (meta) metaBySrc.set(src, meta);
    return src;
  },
  deliver: (_key, src) => {
    const meta = metaBySrc.get(src);
    metaBySrc.delete(src);
    // Fetched while the panel moved to another desktop: not this one's picture.
    if (!meta || !isDesktopShown(meta.threadId)) {
      URL.revokeObjectURL(src);
      return;
    }
    const { seq, width, height, at } = meta;
    useDesktopPanelStore.getState().applyStreamFrame({ src, seq, width, height, at });
  },
  onError: (error, lost) =>
    log.warn('desktop stream frame unavailable', {
      lost,
      error: error instanceof Error ? error.message : String(error),
    }),
});

function inlineJpegBlobPart(payload: WSDesktopStreamFrameData['data']): BlobPart | null {
  if (payload instanceof Uint8Array) {
    return payload.buffer instanceof ArrayBuffer
      ? new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength)
      : new Uint8Array(payload);
  }
  if (payload instanceof ArrayBuffer) return new Uint8Array(payload);
  return null;
}

/**
 * A stream frame arrived from the server: a video frame inline, an inline
 * binary JPEG, or an HTTP reference fallback for oversized JPEGs. One of a
 * desktop the panel does not show is dropped.
 */
export function pushDesktopStreamFrame(data: WSDesktopStreamFrameData): void {
  if (!isDesktopShown(data.threadId)) return;
  if (data.codec === 'h264') {
    desktopStreamVideo.push(data);
    return;
  }
  const inlineJpeg = inlineJpegBlobPart(data.data);
  if (inlineJpeg) {
    const { seq, width, height, at } = data;
    const src = URL.createObjectURL(new Blob([inlineJpeg], { type: 'image/jpeg' }));
    useDesktopPanelStore.getState().applyStreamFrame({ src, seq, width, height, at });
    return;
  }
  if (!data.url?.startsWith(RESOURCE_PREFIX)) return;
  const { seq, width, height, at, threadId } = data;
  metaByUrl.set(data.url, { seq, width, height, at, threadId });
  while (metaByUrl.size > MAX_WAITING) {
    const oldest = metaByUrl.keys().next().value;
    if (oldest === undefined) break;
    metaByUrl.delete(oldest);
  }
  fetcher.push('desktop', data.url);
}
