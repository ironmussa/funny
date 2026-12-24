import { afterEach, describe, expect, spyOn, test } from 'bun:test';

import { activeTrace, type TraceContext } from '@funny/shared/lib/trace-context';
import { Hono } from 'hono';

import { traceFormat } from '../../lib/logger.js';
import { startSpan, telemetry } from '../../lib/telemetry.js';
import { tracingMiddleware } from '../../middleware/tracing.js';

const TRACE = 'a'.repeat(32);
const SPAN = 'b'.repeat(16);
const addSpan = spyOn(telemetry, 'addSpan').mockImplementation(() => {});

afterEach(() => {
  addSpan.mockClear();
});

function appWith(onRequest: () => void = () => {}): Hono {
  const app = new Hono();
  app.use('/api/*', tracingMiddleware);
  app.get('/api/threads/:id', (c) => {
    onRequest();
    return c.json({});
  });
  app.get('/api/broken', () => {
    throw new Error('boom');
  });
  app.all('/api/*', (c) => c.json({}));
  return app;
}

const spans = () => addSpan.mock.calls.map(([span]) => span);

describe('tracingMiddleware', () => {
  test("continues the browser's trace and names the span after the route", async () => {
    await appWith().request('/api/threads/7', {
      headers: { traceparent: `00-${TRACE}-${SPAN}-01` },
    });

    expect(spans()).toMatchObject([
      { traceId: TRACE, parentSpanId: SPAN, name: 'GET /api/threads/:id', status: { code: 1 } },
    ]);
  });

  test('links the logs and spans of the request', async () => {
    let seen: TraceContext | undefined;
    let log: object | boolean = false;
    await appWith(() => {
      seen = activeTrace();
      log = traceFormat().transform({ level: 'info', message: 'x' });
      startSpan('thread.load').end();
    }).request('/api/threads/7');

    const [child, request] = spans();
    expect(child).toMatchObject({ traceId: request.traceId, parentSpanId: request.spanId });
    expect(seen).toEqual({ traceId: request.traceId, spanId: request.spanId });
    expect(log).toMatchObject({ traceId: request.traceId, spanId: request.spanId });
    expect(traceFormat().transform({ level: 'info', message: 'x' })).not.toHaveProperty('traceId');
  });

  test('marks a failed request, and never puts a raw path in a name', async () => {
    const app = appWith();
    await app.request('/api/broken');
    await app.request('/api/files/some-id');
    await app.request('/api/trpc/threads.list');

    expect(spans().map((span) => [span.name, span.status?.code])).toEqual([
      ['GET /api/broken', 2],
      ['GET runner proxy', 1],
      ['GET /api/trpc/threads.list', 1],
    ]);
  });
});
