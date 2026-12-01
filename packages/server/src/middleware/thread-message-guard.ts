/**
 * A follow-up from a browser may not claim to come from another thread
 * (openspec thread-to-thread-messages). Only the server's own delivery of a
 * thread message carries `threadMessage`, and it goes straight to the
 * receiver's runner (`postThreadFollowUp`), never through this route; a
 * request on `POST /api/threads/:id/message` that carries the field is
 * refused before it reaches the runner, so no user or sharee can make a
 * message read as written by another thread.
 */

import type { Context, Next } from 'hono';
import { z } from 'zod';

import type { ServerEnv } from '../lib/types.js';

/** A JSON body that names a sending thread, whatever else it holds. */
const claimsAThread = z
  .looseObject({ threadMessage: z.unknown() })
  .refine((body) => body.threadMessage !== undefined);

export async function refuseForgedThreadMessage(c: Context<ServerEnv>, next: Next) {
  // Not JSON: the runner's own validation answers it.
  const body = await c.req.json().catch(() => null);
  if (claimsAThread.safeParse(body).success) {
    return c.json({ error: 'A follow-up cannot claim to come from another thread.' }, 400);
  }
  return next();
}
