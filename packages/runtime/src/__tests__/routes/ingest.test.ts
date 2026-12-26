import { describe, test, expect, vi, beforeEach, afterAll, mock } from 'bun:test';

import { Hono } from 'hono';

// Mock the ingest mapper
const defaultHandleIngestEvent = () => ({ threadId: 'test-thread-1' });
const mockHandleIngestEvent = vi.fn(defaultHandleIngestEvent);
mock.module('../../services/ingest-mapper.js', () => ({
  handleIngestEvent: mockHandleIngestEvent,
}));

const TEST_SECRET = 'test-webhook-secret-123';

// The route reads INGEST_WEBHOOK_SECRET at module level, so set it before importing
const originalSecret = process.env.INGEST_WEBHOOK_SECRET;
process.env.INGEST_WEBHOOK_SECRET = TEST_SECRET;

// Import AFTER setting the env var so the module-level const picks it up
const { ingestRoutes } = await import('../../routes/ingest.js');

describe('Ingest Routes', () => {
  let app: Hono;

  afterAll(() => {
    // Restore original env
    if (originalSecret === undefined) {
      delete process.env.INGEST_WEBHOOK_SECRET;
    } else {
      process.env.INGEST_WEBHOOK_SECRET = originalSecret;
    }
  });

  beforeEach(() => {
    // bun's mockReset drops the vi.fn(impl) implementation (vitest restored it).
    mockHandleIngestEvent.mockReset();
    mockHandleIngestEvent.mockImplementation(defaultHandleIngestEvent);
    app = new Hono();
    app.route('/ingest', ingestRoutes);
  });

  test('POST /ingest/webhook processes valid event', async () => {
    const res = await app.request('/ingest/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Webhook-Secret': TEST_SECRET },
      body: JSON.stringify({
        event_type: 'pipeline.accepted',
        request_id: 'req-123',
        timestamp: new Date().toISOString(),
        data: { title: 'Test' },
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe('ok');
    expect(mockHandleIngestEvent).toHaveBeenCalledTimes(1);
  });

  test('POST /ingest/webhook rejects missing event_type', async () => {
    const res = await app.request('/ingest/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Webhook-Secret': TEST_SECRET },
      body: JSON.stringify({
        request_id: 'req-123',
        timestamp: new Date().toISOString(),
        data: {},
      }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain('event_type');
  });

  test('POST /ingest/webhook skips events without request_id or thread_id', async () => {
    const res = await app.request('/ingest/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Webhook-Secret': TEST_SECRET },
      body: JSON.stringify({
        event_type: 'pipeline.accepted',
        timestamp: new Date().toISOString(),
        data: {},
      }),
    });
    // System-level events without request_id/thread_id are skipped gracefully
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.skipped).toBe(true);
  });

  test('POST /ingest/webhook rejects missing timestamp', async () => {
    const res = await app.request('/ingest/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Webhook-Secret': TEST_SECRET },
      body: JSON.stringify({
        event_type: 'pipeline.accepted',
        request_id: 'req-123',
        data: {},
      }),
    });
    expect(res.status).toBe(400);
  });

  test('POST /ingest/webhook rejects non-object data', async () => {
    const res = await app.request('/ingest/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Webhook-Secret': TEST_SECRET },
      body: JSON.stringify({
        event_type: 'pipeline.accepted',
        request_id: 'req-123',
        timestamp: new Date().toISOString(),
        data: 'not an object',
      }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain('data must be an object');
  });

  const postWebhook = (body: string, secret = TEST_SECRET) =>
    app.request('/ingest/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Webhook-Secret': secret },
      body,
    });

  // Regression (#751): a malformed body used to answer 500 or reach the mapper.
  test.each([
    ['invalid JSON', '{not json'],
    ['null', 'null'],
    ['an array', '[]'],
    [
      'an event_type that is not text',
      '{"event_type":5,"request_id":"r","timestamp":"t","data":{}}',
    ],
    [
      'a request_id that is not text',
      '{"event_type":"e","request_id":{},"timestamp":"t","data":{}}',
    ],
    [
      'metadata that is not an object',
      '{"event_type":"e","request_id":"r","timestamp":"t","data":{},"metadata":"m"}',
    ],
  ])('POST /ingest/webhook answers 400 to %s', async (_name, body) => {
    expect((await postWebhook(body)).status).toBe(400);
    expect(mockHandleIngestEvent).not.toHaveBeenCalled();
    // The secret is still checked before the body is read.
    expect((await postWebhook(body, 'wrong')).status).toBe(401);
  });

  test('POST /ingest/webhook passes data and metadata on unchanged', async () => {
    const event = {
      event_type: 'pipeline.cli_message',
      request_id: 'req-123',
      thread_id: 'thread-1',
      timestamp: '2026-01-01T00:00:00.000Z',
      data: { cli_message: { type: 'assistant', content: [{ n: 1, x: null }] }, cost: 0.5 },
      metadata: { projectId: 'p1', nested: { deep: [true] } },
    };
    expect((await postWebhook(JSON.stringify(event))).status).toBe(200);
    expect(mockHandleIngestEvent).toHaveBeenCalledWith(event);
  });

  test.each(['"data":null', '"data":[]', '"metadata":{}'])(
    'POST /ingest/webhook says that data must be an object when the event has %s',
    async (rest) => {
      const res = await postWebhook(`{"event_type":"e","request_id":"r","timestamp":"t",${rest}}`);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'Invalid event: data must be an object' });
    },
  );

  test('POST /ingest/webhook skips a system event whatever its data', async () => {
    const res = await postWebhook('{"event_type":"director.activated","timestamp":"t"}');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', skipped: true });
  });

  test('POST /ingest/webhook returns 500 when handler throws', async () => {
    mockHandleIngestEvent.mockImplementation(() => {
      throw new Error('Processing failed');
    });

    const res = await app.request('/ingest/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Webhook-Secret': TEST_SECRET },
      body: JSON.stringify({
        event_type: 'pipeline.accepted',
        request_id: 'req-123',
        timestamp: new Date().toISOString(),
        data: { title: 'Test' },
      }),
    });
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe('Internal error processing event');
  });
});
