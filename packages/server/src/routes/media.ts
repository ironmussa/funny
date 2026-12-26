/**
 * Direct-media URL signing (transport C).
 *
 * POST /api/media/sign  { path }  → { url: string | null }
 *
 * When the requesting user's runner advertised a browser-reachable
 * `publicMediaUrl` (`RUNNER_PUBLIC_MEDIA_URL`), we mint a short-lived HMAC-signed
 * URL to that runner's `/api/files/raw-signed` so the browser streams the media
 * directly from the runner (native Range/seek, no bytes through the gRPC tunnel).
 * When no public URL is configured, we return `{ url: null }` and the client
 * falls back to the proxied `/api/files/raw` (transport A).
 *
 * Security: the signature only AUTHENTICATES (it proves the server minted it).
 * The runner STILL runs the same per-user project-scope check on redemption, so
 * this endpoint does not need to re-validate the path against the filesystem —
 * it only confirms the user is authenticated and binds {path, userId, expiry}.
 *
 * Per-runner keys (security H1): the URL is signed with the TARGET runner's
 * media key (`deriveRunnerMediaKey(deriveRunnerForwardingKey(root, runnerId))`),
 * so a URL minted for runner A does not verify on runner B, and no runner ever
 * needs the deployment-wide `RUNNER_AUTH_SECRET` to verify.
 */

import {
  MEDIA_URL_DEFAULT_TTL_MS,
  buildSignedMediaUrl,
} from '@funny/shared/auth/media-url-signature';
import { deriveRunnerForwardingKey, deriveRunnerMediaKey } from '@funny/shared/auth/runner-keys';
import { requiredText } from '@funny/shared/validation/body-helpers';
import { Hono } from 'hono';
import { z } from 'zod';

import { log } from '../lib/logger.js';
import { threadContextQuery } from '../lib/thread-context.js';
import type { ServerEnv } from '../lib/types.js';
import { getRunnerPublicMediaUrl } from '../services/runner-manager.js';
import { resolveRunner } from '../services/runner-resolver.js';
import { parseJsonBody } from '../validation/request.js';

export const mediaRoutes = new Hono<ServerEnv>();

const signMediaBody = z.object({ path: requiredText('path is required') });

mediaRoutes.post('/sign', async (c) => {
  const userId = c.get('userId');
  if (!userId) return c.json({ error: 'Unauthorized' }, 401);

  const parsed = await parseJsonBody(c, signMediaBody);
  if (parsed.isErr()) return c.json({ error: parsed.error.message }, 400);
  const { path } = parsed.value;

  const secret = process.env.RUNNER_AUTH_SECRET;
  if (!secret) {
    // No shared secret → cannot sign. Fall back to the tunnel transparently.
    return c.json({ url: null });
  }

  // Resolve the requesting user's runner: the one the open thread runs on (its
  // sandbox, for a sandbox thread), else the user's runner — never another
  // user's runner (the runner-isolation invariant holds).
  const resolved = await resolveRunner(
    c.req.path,
    threadContextQuery(c),
    userId,
    c.env?.runnerPresence,
  );
  if (!resolved) return c.json({ url: null });

  const publicMediaUrl = await getRunnerPublicMediaUrl(resolved.runnerId);
  if (!publicMediaUrl) return c.json({ url: null });

  const url = buildSignedMediaUrl(
    publicMediaUrl,
    { path, userId, expires: Date.now() + MEDIA_URL_DEFAULT_TTL_MS },
    deriveRunnerMediaKey(deriveRunnerForwardingKey(secret, resolved.runnerId)),
  );

  log.info('Signed direct-media URL issued', {
    namespace: 'media',
    userId,
    runnerId: resolved.runnerId,
  });

  return c.json({ url });
});
