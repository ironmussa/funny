import { AVATAR_ORIGINS } from '@funny/shared/avatar-policy';
import { FRAME_SRC, frameAncestorsFor } from '@funny/shared/frame-policy';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { cors } from 'hono/cors';
import { logger as honoLogger } from 'hono/logger';
import { secureHeaders } from 'hono/secure-headers';

import { authMiddleware } from '../middleware/auth.js';
import { handleError } from '../middleware/error-handler.js';
import { defaultRateLimit } from '../middleware/rate-limit.js';
import { tracingMiddleware } from '../middleware/tracing.js';
import { ingestRoutes } from '../routes/ingest.js';
import type { HonoEnv } from '../types/hono-env.js';

/**
 * Security HI-8 + HI-9: CSP/HSTS posture for any Hono app that may serve the
 * SPA dist or otherwise hand HTML to a browser. Previously the runtime used
 * `secureHeaders()` with defaults (no CSP, no HSTS) — when the runner was
 * reached directly (dev mode or `WS_TUNNEL_ONLY=false`) the SPA loaded with
 * materially weaker headers than via the server, so any XSS that slipped
 * past the server's CSP would face no second layer here.
 *
 * The connect-src policy below intentionally drops the legacy global `ws:`
 * source (HI-9): `'self'` already authorises same-origin `ws://` /
 * `wss://` upgrades, so the wildcard was both broader than needed and a
 * convenient exfil channel for any compromised script.
 */
export function buildSecureHeadersConfig() {
  return {
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      // Satteri compiles WebAssembly; JavaScript eval remains prohibited.
      scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
      // Monaco editor workers are bundled via Vite's `?worker` imports and
      // served from same-origin in prod; dev builds may use blob: URLs.
      workerSrc: ["'self'", 'blob:'],
      // Acknowledged limitation (M3): the SPA uses inline `style=` props +
      // Radix UI primitives that compute positioning inline at runtime.
      // Mirrors the server's config so the runtime doesn't become the
      // weaker tier.
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:', 'https://avatars.githubusercontent.com'],
      connectSrc: ["'self'", ...AVATAR_ORIGINS],
      fontSrc: ["'self'", 'data:'],
      objectSrc: ["'none'"],
      // Only the raw-file response may be framed, and only by the app (#222).
      frameAncestors: [(c: Context) => frameAncestorsFor(c.req.path)],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      // Same-origin frames only: the PDF preview iframes `/api/files/raw` (#222).
      frameSrc: FRAME_SRC,
    },
    // Match the server: Satteri's WASM workers require shared memory.
    crossOriginOpenerPolicy: 'same-origin' as const,
    crossOriginEmbedderPolicy: 'require-corp' as const,
    strictTransportSecurity: 'max-age=31536000; includeSubDomains',
    xContentTypeOptions: true,
  };
}

const SIGNED_MEDIA_PATH = '/api/files/raw-signed';

/**
 * A signed media URL exists to be loaded by the app from another origin (the
 * server's, or Vite's in development), which `secureHeaders()`'s default
 * `Cross-Origin-Resource-Policy: same-origin` makes the browser refuse. The
 * signature is what authorizes the read. Mount it BEFORE `secureHeaders()`,
 * which writes its headers over the route's own once the route answered.
 */
const allowCrossOriginEmbedding: MiddlewareHandler = async (c, next) => {
  await next();
  c.res.headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
};

interface Options {
  /** Client dev server port for CORS (default: 5173) */
  clientPort: number;
  /** Custom CORS origin (comma-separated) */
  corsOrigin: string | undefined;
}

/**
 * Wires the global middleware stack: error handler, request logger, secure
 * headers, CORS, default rate limit, tracing, ingest passthrough, then
 * runner auth. Order matters and matches the original sequence in app.ts.
 */
export function setupMiddleware(app: Hono<HonoEnv>, { clientPort, corsOrigin }: Options): void {
  app.onError(handleError);

  app.use('*', honoLogger());
  app.use(SIGNED_MEDIA_PATH, allowCrossOriginEmbedding);
  app.use('*', secureHeaders(buildSecureHeadersConfig()));
  app.use(
    '*',
    cors({
      origin: corsOrigin
        ? corsOrigin.split(',').map((o) => o.trim())
        : (origin: string) => {
            const allowed = [`http://localhost:${clientPort}`, `http://127.0.0.1:${clientPort}`];
            if (allowed.includes(origin)) return origin;
            return undefined;
          },
      credentials: true,
    }),
  );
  app.use('/api/*', defaultRateLimit());
  app.use('/api/*', tracingMiddleware);
  app.route('/api/ingest', ingestRoutes);

  // Auth middleware: validates X-Runner-Auth from server proxy, or direct sessions
  app.use('/api/*', authMiddleware);
}
