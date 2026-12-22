/**
 * Middleware that wraps Better Auth's sign-in endpoints to apply the
 * per-identifier failure throttle defined in `lib/login-throttle.ts`.
 *
 * Better Auth doesn't (yet) ship a per-account lockout, so we sandwich its
 * handler: read the identifier from the request body, refuse with 429 if
 * the account is currently locked, otherwise pass through and inspect the
 * response status to record success/failure.
 *
 * The account is the one Better Auth will check: the field its path reads, from
 * the same JSON body, resolved to the user, so signing in by email and by
 * username share one counter. A body this middleware cannot read the same way
 * (another content type, no such field) is refused, never passed unthrottled.
 */

import { parseStoredJson } from '@funny/shared/json-validation';
import { eq } from 'drizzle-orm';
import type { Context, Next } from 'hono';
import { z } from 'zod';

import { db, dbAll } from '../db/index.js';
import * as schema from '../db/schema.js';
import { log } from '../lib/logger.js';
import {
  checkLoginAllowed,
  recordLoginFailure,
  recordLoginSuccess,
} from '../lib/login-throttle.js';
import type { ServerEnv } from '../lib/types.js';

/** The field each credential sign-in of Better Auth reads the account from. */
const IDENTIFIER_FIELDS = { email: 'email', username: 'username' } as const;
type CredentialPath = keyof typeof IDENTIFIER_FIELDS;

const identifierSchema = z.string().trim().toLowerCase().min(1);
const signInBodySchema = z.object({
  email: identifierSchema.optional().catch(undefined),
  username: identifierSchema.optional().catch(undefined),
});

/** Which credential sign-in a path is, or null (a social sign-in, say). */
function credentialPath(path: string): CredentialPath | null {
  const name = path.replace(/\/+$/, '').split('/').pop() ?? '';
  return name === 'email' || name === 'username' ? name : null;
}

/**
 * The account the body names, or null when Better Auth could read another one
 * from it: a body that is JSON but sent as a form is a form to Better Auth.
 */
async function readIdentifier(c: Context<ServerEnv>, path: CredentialPath): Promise<string | null> {
  const mediaType = c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (mediaType !== 'application/json') return null;
  // A copy: Better Auth's handler runs next and needs an unread stream.
  const text = await c.req.raw
    .clone()
    .text()
    .catch(() => '');
  const parsed = parseStoredJson(signInBodySchema, text, 'sign-in body');
  return (parsed.ok && parsed.value[IDENTIFIER_FIELDS[path]]) || null;
}

/** The counter of an account: the user's id, or the identifier when no user has it. */
async function throttleKey(path: CredentialPath, identifier: string): Promise<string> {
  const column = path === 'email' ? schema.user.email : schema.user.username;
  const [row] = await dbAll<{ id: string }>(
    db.select({ id: schema.user.id }).from(schema.user).where(eq(column, identifier)).limit(1),
  );
  return row ? `user:${row.id}` : identifier;
}

export async function loginThrottleMiddleware(c: Context<ServerEnv>, next: Next) {
  // Only apply to actual credential submissions.
  const path = c.req.method === 'POST' ? credentialPath(c.req.path) : null;
  if (!path) return next();

  const named = await readIdentifier(c, path);
  if (!named) {
    log.warn('Sign-in request without a readable identifier refused', { namespace: 'auth' });
    return c.json({ error: `A JSON body with ${IDENTIFIER_FIELDS[path]} is required` }, 400);
  }
  const identifier = await throttleKey(path, named);

  const status = checkLoginAllowed(identifier);
  if (!status.ok) {
    log.warn('Sign-in rejected: account locked', {
      namespace: 'auth',
      identifier,
      retryAfterSec: status.retryAfterSec,
    });
    return c.json(
      {
        error: 'Too many failed attempts. Try again later.',
        retryAfterSec: status.retryAfterSec,
      },
      429,
      { 'Retry-After': String(status.retryAfterSec) },
    );
  }

  await next();

  // Inspect Better Auth's response to record outcome. Better Auth returns
  // 200 on success and 4xx (typically 401 or 400) on failure.
  const responseStatus = c.res.status;
  if (responseStatus >= 200 && responseStatus < 300) {
    recordLoginSuccess(identifier);
  } else if (responseStatus === 401 || responseStatus === 400 || responseStatus === 403) {
    recordLoginFailure(identifier, { responseStatus });
  }
  // Other statuses (429, 500) are infrastructure failures, not credential
  // failures — leave the counter untouched.
}
