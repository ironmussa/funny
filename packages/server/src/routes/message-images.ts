/**
 * `GET /api/threads/:id/messages/:messageId/images/:index`: one image of a
 * message (openspec `message-image-references`). REST, not tRPC: an `<img>`
 * loads it. `GET /api/threads/:id/queue/:messageId/images/:index` is the same
 * for a message still in the thread's queue.
 */

import type { Context } from 'hono';

import { repos } from '../db/repos.js';
import { readServedImage } from '../lib/message-images.js';
import type { ServerEnv } from '../lib/types.js';
import { queuedImages } from '../services/message-queue-repository.js';

/**
 * Kept by the browser, asked again on each use: whoever lost access to the
 * thread, or signed in on the same browser, gets no image from the cache.
 */
const CACHE_CONTROL = 'private, no-cache';

const notFound = (c: Context<ServerEnv>) => c.json({ error: 'Image not found' }, 404);

type ReadStoredImages = (threadId: string, messageId: string) => Promise<string | null>;

/** Runs behind `requireThreadView`, which answers 404 to anyone who may not view the thread. */
async function serveStoredImage(
  c: Context<ServerEnv>,
  readImages: ReadStoredImages,
): Promise<Response> {
  const index = Number(c.req.param('index'));
  const messageId = c.req.param('messageId');
  if (!messageId || !Number.isInteger(index) || index < 0) return notFound(c);

  // The URL names the content: a copy the browser keeps of this version is good.
  const kept = c.req.header('If-None-Match');
  const version = c.req.query('v');
  if (version && kept === `"${version}"`) {
    return c.body(null, 304, { ETag: kept, 'Cache-Control': CACHE_CONTROL });
  }

  const stored = await readImages(c.get('thread').id, messageId);
  const image = readServedImage(stored, index);
  if (!image) return notFound(c);
  return c.body(image.bytes, 200, {
    'Content-Type': image.mediaType,
    'Cache-Control': CACHE_CONTROL,
    ETag: `"${image.version}"`,
  });
}

/** An image of a message of the conversation. */
export const serveMessageImage = (c: Context<ServerEnv>) =>
  serveStoredImage(c, (threadId, messageId) =>
    repos.messages().getMessageImages(threadId, messageId),
  );

/** An image of a message that still waits in the thread's queue. */
export const serveQueuedImage = (c: Context<ServerEnv>) => serveStoredImage(c, queuedImages);
