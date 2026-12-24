/**
 * The images of a stored message as a client gets them (openspec
 * `message-image-references`): a reference in the thread's answer, and the
 * bytes from their own URL.
 */

import { createHash } from 'node:crypto';

import type { ImageAttachment, MessageImage } from '@funny/shared';
import { parseStoredJson } from '@funny/shared/json-validation';
import { z } from 'zod';

const MEDIA_TYPES = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
] as const satisfies readonly ImageAttachment['source']['media_type'][];

/**
 * An image this server serves by URL. The column also holds what an imported
 * transcript or a sandbox wrote: anything else stays inline, and is never
 * answered with a type it chose.
 */
const servedImage = z.object({
  type: z.literal('image'),
  source: z.object({
    type: z.literal('base64'),
    media_type: z.enum(MEDIA_TYPES),
    data: z.string().min(1),
  }),
});

/** Names the content, so an edited draft's image has another URL. */
function imageVersion(data: string): string {
  return createHash('sha256').update(data).digest('base64url').slice(0, 22);
}

/** A message's images as references to `GET /api/threads/:id/messages/:messageId/images/:index`. */
export function toImageReferences(
  message: { id: string; threadId: string },
  images: readonly ImageAttachment[],
): MessageImage[] {
  const base = `/api/threads/${encodeURIComponent(message.threadId)}/messages/${encodeURIComponent(message.id)}/images`;
  return images.map((image, index) => {
    const served = servedImage.safeParse(image);
    if (!served.success) return image;
    const { media_type, data } = served.data.source;
    return {
      type: 'image',
      source: {
        type: 'url',
        media_type,
        url: `${base}/${index}?v=${imageVersion(data)}`,
        base64Length: data.length,
      },
    };
  });
}

export interface ServedImage {
  mediaType: string;
  bytes: Uint8Array<ArrayBuffer>;
  version: string;
}

/** The image at `index` of a stored `messages.images`, or null when there is none to serve. */
export function readServedImage(stored: string | null, index: number): ServedImage | null {
  if (!stored) return null;
  const images = parseStoredJson(z.array(z.unknown()), stored, 'message images');
  if (!images.ok) return null;
  const image = servedImage.safeParse(images.value[index]);
  if (!image.success) return null;
  const { media_type, data } = image.data.source;
  return {
    mediaType: media_type,
    bytes: Uint8Array.from(Buffer.from(data, 'base64')),
    version: imageVersion(data),
  };
}
