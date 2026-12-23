/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: http-route
 * @domain layer: presentation
 *
 * GitHub App webhook intake (`POST /api/webhooks/github`, openspec
 * factory-definition-and-measurement, D6). Mounted before session middleware:
 * authenticated solely by `X-Hub-Signature-256` over the raw request body.
 *
 * Security invariants:
 * - Refuses all deliveries with 401 when no webhook secret is configured or
 *   the HMAC signature does not match, recording an audit entry.
 * - Deduplicates deliveries atomically by `X-GitHub-Delivery`.
 * - Takes ONLY `repository.full_name` from the payload to wake that
 *   repository's factories; all issue/PR/check state is read fresh from GitHub.
 * - `github_app_authorization` (GitHub sends it to every App) ends the
 *   connection of the account that revoked the App, by its GitHub user ID.
 */

import { GITHUB_APP_WEBHOOK_EVENTS } from '@funny/shared/contracts/github-app';
import { parseStoredJson } from '@funny/shared/json-validation';
import { Hono } from 'hono';
import { z } from 'zod';

import { audit } from '../lib/audit.js';
import { log } from '../lib/logger.js';
import type { ServerEnv } from '../lib/types.js';
import {
  createRepositoryWakeCoalescer,
  createWebhookDeliveryStore,
  verifyGithubWebhookSignature,
  type WebhookDeliveryStore,
} from '../services/factory/intake/index.js';
import {
  loadGithubAppConfig,
  loadGithubAppWebhookSecret,
  sqlSettingsStore,
} from '../services/github-app/app-config.js';
import { userConnections } from '../services/github-app/user-connection.js';

const MAX_WEBHOOK_BYTES = 512 * 1024;
const WAKE_EVENTS = new Set<string>(GITHUB_APP_WEBHOOK_EVENTS);

const webhookRepoSchema = z.object({
  repository: z
    .object({
      full_name: z.string().min(1).max(200),
    })
    .optional(),
});

const authorizationSchema = z.object({
  action: z.string(),
  sender: z.object({ id: z.number().int() }),
});

export interface GithubWebhookRouteDeps {
  getSecret?: () => Promise<string | null>;
  deliveryStore?: WebhookDeliveryStore;
  onRepositoryWake?: (repository: string) => void | Promise<void>;
  /** A GitHub account revoked its authorization of the App. */
  onAuthorizationRevoked?: (githubUserId: string) => Promise<void>;
  coalesceWindowMs?: number;
  now?: () => Date;
}

function extractRepositoryName(rawBody: string): string | null {
  const parsed = parseStoredJson(webhookRepoSchema, rawBody, 'github webhook payload');
  if (!parsed.ok) return null;
  return parsed.value.repository?.full_name ?? null;
}

/** The account that revoked the App, when the event says so. */
function revokedAccount(rawBody: string): string | null {
  const parsed = parseStoredJson(authorizationSchema, rawBody, 'github authorization payload');
  return parsed.ok && parsed.value.action === 'revoked' ? String(parsed.value.sender.id) : null;
}

/** Production: the connection through the deployment's App ends. */
async function endConnectionOf(githubUserId: string): Promise<void> {
  const app = await loadGithubAppConfig(process.env, sqlSettingsStore);
  if (app.isOk() && app.value) {
    await userConnections.revokedOnGithub(app.value.appId, githubUserId);
  }
}

function auditRefusal(
  secretPresent: boolean,
  deliveryId: string | undefined,
  event: string | undefined,
): void {
  audit({
    action: 'factory.webhook_refused',
    actorId: 'github-webhook',
    detail: secretPresent
      ? 'Invalid or missing X-Hub-Signature-256'
      : 'Webhook secret not configured',
    meta: {
      deliveryId: deliveryId ?? null,
      event: event ?? null,
    },
  });
}

async function readBoundedBody(
  contentLength: string | undefined,
  readText: () => Promise<string>,
): Promise<string | null> {
  if (Number(contentLength ?? 0) > MAX_WEBHOOK_BYTES) return null;
  const rawBody = await readText();
  return rawBody.length > MAX_WEBHOOK_BYTES ? null : rawBody;
}

export function githubWebhookRoutes(deps: GithubWebhookRouteDeps = {}) {
  const getSecret =
    deps.getSecret ?? (() => loadGithubAppWebhookSecret(process.env, sqlSettingsStore));
  const store = deps.deliveryStore ?? createWebhookDeliveryStore();
  const now = deps.now ?? (() => new Date());
  const onAuthorizationRevoked = deps.onAuthorizationRevoked ?? endConnectionOf;
  const coalescer = createRepositoryWakeCoalescer({
    windowMs: deps.coalesceWindowMs,
    onWake:
      deps.onRepositoryWake ??
      ((repository) => {
        log.info('GitHub webhook woke repository factories', {
          namespace: 'factory-webhook',
          repository,
        });
      }),
  });

  async function handleDelivery(event: string, repository: string | null, rawBody: string) {
    if (event === 'github_app_authorization') {
      const account = revokedAccount(rawBody);
      if (account) await onAuthorizationRevoked(account);
    }
    if (repository && WAKE_EVENTS.has(event)) coalescer.notify(repository);
  }

  const routes = new Hono<ServerEnv>();

  routes.post('/', async (c) => {
    const rawBody = await readBoundedBody(c.req.header('content-length'), () => c.req.text());
    if (rawBody === null) return c.json({ error: 'Payload too large' }, 413);

    const secret = await getSecret();
    const deliveryId = c.req.header('x-github-delivery')?.trim();
    const event = c.req.header('x-github-event')?.trim();
    if (
      !secret ||
      !verifyGithubWebhookSignature(rawBody, c.req.header('x-hub-signature-256'), secret)
    ) {
      auditRefusal(Boolean(secret), deliveryId, event);
      return c.json({ error: 'Unauthorized' }, 401);
    }

    if (!deliveryId || !event) {
      return c.json({ error: 'Missing X-GitHub-Delivery or X-GitHub-Event' }, 400);
    }

    const repository = extractRepositoryName(rawBody);
    const isNew = await store.recordDelivery({
      deliveryId,
      repository,
      event,
      receivedAt: now().toISOString(),
    });
    if (!isNew) return c.json({ ok: true, duplicate: true }, 200);

    await handleDelivery(event, repository, rawBody);
    return c.json({ ok: true, duplicate: false }, 200);
  });

  return routes;
}
