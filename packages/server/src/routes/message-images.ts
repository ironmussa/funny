/**
 * `GET /api/threads/:id/messages/:messageId/images/:index`: one image of a
 * message (openspec `message-image-references`). REST, not tRPC: an `<img>`
 * loads it.
 */

import type { Context } from 'hono';

import { repos } from '../db/repos.js';
import { readServedImage } from '../lib/message-images.js';
import type { ServerEnv } from '../lib/types.js';

/**
 * Kept by the browser, asked again on each use: whoever lost access to the
 * thread, or signed in on the same browser, gets no image from the cache.
 */
const CACHE_CONTROL = 'private, no-cache';

const notFound = (c: Context<ServerEnv>) => c.json({ error: 'Image not found' }, 404);

/** Runs behind `requireThreadView`, which answers 404 to anyone who may not view the thread. */
export async function serveMessageImage(c: Context<ServerEnv>): Promise<Response> {
  const index = Number(c.req.param('index'));
  const messageId = c.req.param('messageId');
  if (!messageId || !Number.isInteger(index) || index < 0) return notFound(c);

  // The URL names the content: a copy the browser keeps of this version is good.
  const kept = c.req.header('If-None-Match');
  const version = c.req.query('v');
  if (version && kept === `"${version}"`) {
    return c.body(null, 304, { ETag: kept, 'Cache-Control': CACHE_CONTROL });
  }

  const stored = await repos.messages().getMessageImages(c.get('thread').id, messageId);
  const image = readServedImage(stored, index);
  if (!image) return notFound(c);
  return c.body(image.bytes, 200, {
    'Content-Type': image.mediaType,
    'Cache-Control': CACHE_CONTROL,
    ETag: `"${image.version}"`,
  });
}
