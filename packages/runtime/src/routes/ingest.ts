/**
 * @domain subdomain: External Integration
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 * @domain depends: IngestMapper
 */

/**
 * Ingest webhook route — receives events from external services
 * and translates them into threads/messages visible in the UI.
 *
 * POST /api/ingest/webhook
 *
 * This route is mounted WITHOUT authMiddleware since it uses
 * its own service-to-service authentication via X-Webhook-Secret.
 */

import { timingSafeEqual } from 'crypto';

import type { JsonObject } from '@funny/shared/json';
import { optionalField, requiredText } from '@funny/shared/validation/body-helpers';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';

import { log } from '../lib/logger.js';
import { isPlainObject } from '../lib/value-guards.js';
import { handleIngestEvent, type IngestEvent } from '../services/ingest-mapper.js';
import { resultToResponse } from '../utils/result-response.js';
import { parseJsonBody } from '../validation/request.js';

const ingestRoutes = new Hono();

const EVENT_FIELDS = 'Invalid event: event_type and timestamp are required';

/** What every event has. `data` and `metadata` stay unread until the event is known to be one to handle. */
const ingestEnvelope = z.object({
  event_type: requiredText(EVENT_FIELDS),
  timestamp: requiredText(EVENT_FIELDS),
  request_id: z
    .string()
    .nullish()
    .transform((id) => id ?? ''),
  thread_id: optionalField(z.string()),
});

/** A JSON object passed on as it came: its fields depend on `event_type`, and the mapper reads them. */
const openObject = (field: string) =>
  z.custom<JsonObject>(isPlainObject, `Invalid event: ${field} must be an object`);

const ingestEvent = ingestEnvelope.extend({
  data: openObject('data'),
  metadata: optionalField(openObject('metadata')),
}) satisfies z.ZodType<IngestEvent>;

const WEBHOOK_SECRET = process.env.INGEST_WEBHOOK_SECRET;

// Limit webhook payload to 1 MB to prevent memory exhaustion attacks
ingestRoutes.post(
  '/webhook',
  bodyLimit({ maxSize: 1024 * 1024, onError: (c) => c.json({ error: 'Payload too large' }, 413) }),
  async (c) => {
    // Require webhook secret — reject all requests if not configured
    if (!WEBHOOK_SECRET) {
      return c.json({ error: 'Webhook secret not configured (set INGEST_WEBHOOK_SECRET)' }, 503);
    }

    const provided = c.req.header('X-Webhook-Secret') ?? '';
    if (
      provided.length !== WEBHOOK_SECRET.length ||
      !timingSafeEqual(Buffer.from(provided), Buffer.from(WEBHOOK_SECRET))
    ) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    const envelope = await parseJsonBody(c, ingestEnvelope);
    if (envelope.isErr()) return resultToResponse(c, envelope);

    // Allow events with empty request_id AND no thread_id (e.g. director.activated, director.cycle.completed)
    // — they are system-level events not tied to a specific pipeline run.
    if (!envelope.value.request_id && !envelope.value.thread_id) {
      return c.json({ status: 'ok', skipped: true }, 200);
    }

    const parsed = await parseJsonBody(c, ingestEvent);
    if (parsed.isErr()) return resultToResponse(c, parsed);
    const body = parsed.value;

    try {
      const result = await handleIngestEvent(body);
      return c.json({ status: 'ok', thread_id: result.threadId || undefined }, 200);
    } catch (err: any) {
      log.error('Error processing ingest event', {
        namespace: 'ingest',
        eventType: body.event_type,
        error: err.message,
      });
      return c.json({ error: 'Internal error processing event' }, 500);
    }
  },
);

export { ingestRoutes };
