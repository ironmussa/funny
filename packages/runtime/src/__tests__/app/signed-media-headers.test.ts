/**
 * The app loads signed media straight from the runner, which is another origin.
 * The runner's default `Cross-Origin-Resource-Policy: same-origin` made the
 * browser refuse every one of them (ERR_BLOCKED_BY_RESPONSE.NotSameOrigin).
 */
import { expect, test } from 'bun:test';

import { Hono } from 'hono';

import { setupMiddleware } from '../../app/setup-middleware.js';
import type { HonoEnv } from '../../types/hono-env.js';

const policyOf = async (path: string) => {
  const app = new Hono<HonoEnv>();
  setupMiddleware(app, { clientPort: 5173, corsOrigin: undefined });
  app.get('/api/files/raw-signed', (c) => c.body('PNG'));
  const res = await app.request(path);
  return res.headers.get('Cross-Origin-Resource-Policy');
};

test('only signed media may be loaded from another origin', async () => {
  expect(await policyOf('/api/files/raw-signed')).toBe('cross-origin');
  expect(await policyOf('/api/files/raw')).toBe('same-origin');
  expect(await policyOf('/api/files/read')).toBe('same-origin');
});
