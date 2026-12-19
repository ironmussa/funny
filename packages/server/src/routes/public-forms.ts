/**
 * Public form links (openspec form-artifacts): `/api/public/forms/:token`.
 *
 * A respondent has no funny account. The link's token is the only credential,
 * and it opens one link's form and answers, nothing else. These routes read no
 * session and say nothing about the owner. A revoked link and a token that
 * never existed get the same 404.
 */

import {
  PUBLIC_FORM_BODY_MAX_BYTES,
  artifactLinkToken,
  saveFormAnswerBody,
} from '@funny/shared/contracts/artifacts';
import { Hono, type Context, type Next } from 'hono';
import { bodyLimit } from 'hono/body-limit';

import { createSlidingWindowLimiter, rateLimit } from '../middleware/rate-limit.js';
import { artifactService, type ArtifactError } from '../services/artifacts/index.js';
import { parseJsonBody } from '../validation/request.js';

const PREFIX = '/api/public/forms';
const WINDOW_MS = 60_000;
/** Requests a minute from one address, whatever links it opens. */
const MAX_PER_ADDRESS = 120;
/** Requests a minute on one link, whatever addresses they come from. */
const MAX_PER_LINK = 600;

const STATUS = { 'not-found': 404, invalid: 400, limit: 409, conflict: 409, storage: 500 } as const;

function refuse(c: Context, error: ArtifactError) {
  // A storage message can name tables or rows: a respondent gets none of it.
  const message = error.kind === 'storage' ? 'The form is not available right now' : error.message;
  return c.json({ error: message }, STATUS[error.kind]);
}

const notFound = (c: Context) => c.json({ error: 'Form not found' }, 404);

function publicFormRoutes() {
  const routes = new Hono();
  const perLink = createSlidingWindowLimiter({ windowMs: WINDOW_MS, max: MAX_PER_LINK });

  // The token's shape is checked before the database is read, and the per-link
  // limit counts well-formed tokens only.

  // The token's shape is checked before the database is read, and the per-link
  // limit counts well-formed tokens only.
  const checkToken = async (c: Context, next: Next) => {
    const token = artifactLinkToken.safeParse(c.req.param('token'));
    if (!token.success) return notFound(c);
    if (perLink.hit(token.data)) {
      c.header('Retry-After', String(Math.ceil(WINDOW_MS / 1000)));
      return c.json({ error: 'Too many requests' }, 429);
    }
    return next();
  };
  routes.use('/:token', checkToken);
  routes.use('/:token/*', checkToken);

  routes.get('/:token', async (c) => {
    const form = await artifactService().openForm(c.req.param('token'));
    if (form.isErr()) return refuse(c, form.error);
    c.header('Cache-Control', 'no-store');
    return c.json(form.value);
  });

  routes.put('/:token/answers', async (c) => {
    const body = await parseJsonBody(c, saveFormAnswerBody);
    if (body.isErr()) return c.json({ error: body.error.message }, 400);
    const saved = await artifactService().saveAnswer(
      c.req.param('token'),
      body.value.questionId,
      body.value.answer,
    );
    return saved.isErr() ? refuse(c, saved.error) : c.json(saved.value);
  });

  routes.post('/:token/submit', async (c) => {
    const submitted = await artifactService().submitForm(c.req.param('token'));
    return submitted.isErr() ? refuse(c, submitted.error) : c.json(submitted.value);
  });

  return routes;
}

/** Mount the public form routes with their limits. Call before the session middleware. */
export function mountPublicForms(app: Hono<any>): void {
  app.use(`${PREFIX}/*`, rateLimit({ windowMs: WINDOW_MS, max: MAX_PER_ADDRESS }));
  app.use(
    `${PREFIX}/*`,
    bodyLimit({
      maxSize: PUBLIC_FORM_BODY_MAX_BYTES,
      onError: (c) => c.json({ error: 'Request body too large' }, 413),
    }),
  );
  app.route(PREFIX, publicFormRoutes());
}
