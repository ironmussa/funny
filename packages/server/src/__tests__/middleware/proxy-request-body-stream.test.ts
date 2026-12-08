/**
 * The proxy relays a request body as a stream (the tunnel sends it frame by
 * frame), not as one buffer it read first. The bytes must reach the runner
 * unchanged; a body an earlier handler already read still goes through.
 */

process.env.RUNNER_AUTH_SECRET = 'test-secret';

import { describe, expect, test } from 'bun:test';

import { Hono } from 'hono';

import type { ServerEnv } from '../../lib/types.js';
import { createProxyToRunner } from '../../middleware/proxy.js';
import { createRunnerAccessMock } from '../helpers/proxy-test-mocks.js';

async function collect(body: unknown): Promise<{ streamed: boolean; bytes: number[] }> {
  if (body instanceof Uint8Array) return { streamed: false, bytes: [...body] };
  const bytes: number[] = [];
  for await (const chunk of body as AsyncIterable<Uint8Array>) bytes.push(...chunk);
  return { streamed: true, bytes };
}

function makeApp(readFirst = false) {
  const received: Array<{ streamed: boolean; bytes: number[] }> = [];
  const requests = {
    isAvailable: async () => true,
    request: async (_runnerId: string, request: { body?: unknown }) => {
      received.push(await collect(request.body));
      return { status: 200, headers: { 'content-type': 'application/json' }, body: '{}' };
    },
  };
  const app = new Hono<ServerEnv>();
  app.use('*', async (c, next) => {
    c.set('userId', 'user-1');
    c.set('userRole', 'admin');
    if (readFirst) await c.req.arrayBuffer();
    return next();
  });
  app.all('/api/*', createProxyToRunner({ runnerAccess: createRunnerAccessMock(), requests }));
  return { app, received };
}

describe('proxyToRunner — request bodies', () => {
  test('streams the request body to the runner unchanged', async () => {
    const { app, received } = makeApp();
    const payload = Uint8Array.from([0x00, 0xff, 0x7b, 0x7d, 0x80]);

    const res = await app.request('/api/files/upload', { method: 'POST', body: payload });

    expect(res.status).toBe(200);
    expect(received).toEqual([{ streamed: true, bytes: [...payload] }]);
  });

  test('a body an earlier handler read is still relayed', async () => {
    const { app, received } = makeApp(true);

    const res = await app.request('/api/files/upload', { method: 'POST', body: '{"a":1}' });

    expect(res.status).toBe(200);
    expect(received).toHaveLength(1);
    expect(Buffer.from(received[0].bytes).toString()).toBe('{"a":1}');
  });
});
