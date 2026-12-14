import { existsSync } from 'node:fs';

import { Hono } from 'hono';
import { z } from 'zod';

import {
  handleBrowserSessionMessage,
  type BrowserSessionCommandData,
} from '../app/browser-session-message-handler.js';
import { log } from '../lib/logger.js';
import { isObject } from '../lib/value-guards.js';
import { browserSessionManager } from '../services/browser-session-manager.js';
import type { HonoEnv } from '../types/hono-env.js';
import { resultToResponse } from '../utils/result-response.js';
import { parseJsonBody } from '../validation/request.js';

const NS = 'browser-session';

export const browserSessionRoutes = new Hono<HonoEnv>();

const openBrowserSessionSchema = z.object({
  sessionId: z.string().min(1, 'sessionId is required'),
  url: z.string().min(1, 'url is required'),
});

const browserSessionCommandSchema = z.object({
  type: z.string().startsWith('browser-session:'),
  // Each command reads its own fields; the payload must at least be an object.
  data: z.custom<BrowserSessionCommandData>((value) => isObject(value), 'data must be an object'),
});

/** Internal command endpoint reached only through the authenticated gRPC tunnel. */
browserSessionRoutes.post('/command', async (c) => {
  const parsed = await parseJsonBody(c, browserSessionCommandSchema);
  if (parsed.isErr()) return resultToResponse(c, parsed);
  const handled = handleBrowserSessionMessage(
    parsed.value.type,
    parsed.value.data,
    c.get('userId'),
  );
  return c.json({ handled }, handled ? 202 : 400);
});

/**
 * POST /api/browser-session
 * Body: { sessionId: string, url: string }
 *
 * Spawns (or reuses) a Chromium subprocess for this user and navigates to the
 * URL. The frame stream + readiness signal arrive separately via WebSocket
 * (`browser-session:ready`, `browser-session:frame`). This endpoint returns
 * `202 Accepted` immediately so the client UI can render a spinner.
 */
browserSessionRoutes.post('/', async (c) => {
  const userId = c.get('userId');
  const parsed = await parseJsonBody(c, openBrowserSessionSchema);
  if (parsed.isErr()) return resultToResponse(c, parsed);
  const { sessionId, url } = parsed.value;

  // Fire-and-forget: the spawn takes ~2s, return immediately and let the
  // client wait for the `browser-session:ready` WS event.
  browserSessionManager.open(userId, sessionId, url, { origin: 'panel' }).catch((err) => {
    log.error('browser-session open failed', {
      namespace: NS,
      sessionId,
      url,
      error: String(err),
    });
  });

  return c.json({ status: 'spawning', sessionId }, 202);
});

/**
 * DELETE /api/browser-session/:sessionId
 * Closes the session: disconnects CDP and closes its tab.
 */
browserSessionRoutes.delete('/:sessionId', async (c) => {
  const sessionId = c.req.param('sessionId');
  await browserSessionManager.closeFromClient(c.get('userId'), sessionId, 'user');
  return c.json({ status: 'closed' });
});

/**
 * GET /api/browser-session/threads
 * The caller's threads that hold a live browser session. The client reads it
 * on every connect: the sidebar's "browser open" marks otherwise only come
 * from realtime events, which a page reload never replays.
 */
browserSessionRoutes.get('/threads', (c) => {
  return c.json({ threadIds: browserSessionManager.listThreadsWithSessions(c.get('userId')) });
});

/**
 * GET /api/browser-session/:sessionId/downloads/:downloadId
 * A completed download of the caller's own session, as an attachment
 * (openspec `browser-downloads`). The file is found from the session's own
 * records, never from a path the client sends; another user's session, an
 * unknown id or a download that has not completed answer 404.
 */
browserSessionRoutes.get('/:sessionId/downloads/:downloadId', (c) => {
  const session = browserSessionManager.getOwned(c.get('userId'), c.req.param('sessionId'));
  const record = session?.downloads.get(c.req.param('downloadId'));
  if (!record || record.outcome !== 'completed' || !record.path || !existsSync(record.path)) {
    return c.json({ error: 'not-found' }, 404);
  }
  const file = Bun.file(record.path);
  return new Response(file.stream(), {
    headers: {
      'content-type': 'application/octet-stream',
      'content-length': String(file.size),
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(record.name)}`,
      'x-content-type-options': 'nosniff',
    },
  });
});

/**
 * GET /api/browser-session
 * Returns per-runner stats — used for diagnostics, not by the panel UI.
 */
browserSessionRoutes.get('/', (c) => {
  return c.json(browserSessionManager.getStats());
});
