/**
 * Tests for Group 6 — GitHub webhook intake, signature verification, atomic
 * delivery deduplication, wake coalescing, adaptive polling, and multi-label
 * `intake` entries in `.funny/factory.yaml`.
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { validateFactoryDefinition } from '@funny/shared/contracts/factory-definition';
import { GITHUB_APP_WEBHOOK_EVENTS } from '@funny/shared/contracts/github-app';

import { githubWebhookRoutes } from '../../../routes/github-webhooks.js';
import { parseFactoryDefinitionYaml } from '../../../services/factory/definition/index.js';
import {
  createWebhookDeliveryStore,
  findUnreadyIntakeFlows,
  matchIntakeEntry,
  POLL_INTERVAL_FALLBACK_MS,
  POLL_INTERVAL_WITH_WEBHOOK_MS,
  pollIntervalForRepository,
  signGithubWebhookBody,
  verifyGithubWebhookSignature,
  WEBHOOK_RECENT_WINDOW_MS,
  type WebhookDeliveryDb,
} from '../../../services/factory/intake/index.js';
import { createTestDb } from '../../helpers/test-db.js';

function createMemoryDeliveryDb(): WebhookDeliveryDb {
  return createTestDb().db;
}

describe('verifyGithubWebhookSignature', () => {
  const secret = 'test-webhook-secret-123';
  const body = JSON.stringify({ repository: { full_name: 'acme/funny' } });

  test('accepts a valid sha256 signature and rejects wrong, missing, or empty secret', () => {
    const validSig = signGithubWebhookBody(body, secret);
    expect(verifyGithubWebhookSignature(body, validSig, secret)).toBe(true);
    expect(verifyGithubWebhookSignature(body, `${validSig.slice(0, -1)}0`, secret)).toBe(false);
    expect(verifyGithubWebhookSignature(body, undefined, secret)).toBe(false);
    expect(verifyGithubWebhookSignature(body, validSig, null)).toBe(false);
    expect(verifyGithubWebhookSignature(body, 'md5=deadbeef', secret)).toBe(false);
  });
});

describe('createWebhookDeliveryStore', () => {
  test('deduplicates repeated delivery IDs atomically and prunes old rows', async () => {
    const store = createWebhookDeliveryStore(createMemoryDeliveryDb());
    const first = await store.recordDelivery({
      deliveryId: 'del-1',
      repository: 'acme/funny',
      event: 'issues',
      receivedAt: '2026-01-01T00:00:00.000Z',
    });
    const replay = await store.recordDelivery({
      deliveryId: 'del-1',
      repository: 'acme/funny',
      event: 'issues',
      receivedAt: '2026-01-01T00:00:05.000Z',
    });
    expect(first).toBe(true);
    expect(replay).toBe(false);
    expect(await store.lastDeliveryAt('acme/funny')).toBe('2026-01-01T00:00:00.000Z');

    await store.pruneOlderThan('2026-01-08T00:00:00.000Z');
    expect(await store.lastDeliveryAt('acme/funny')).toBeNull();
  });
});

describe('POST /api/webhooks/github route', () => {
  const secret = 'route-secret-xyz';

  function makeReq(body: string, opts: { sig?: string; id?: string; event?: string } = {}) {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'x-github-delivery': opts.id ?? 'delivery-1',
      'x-github-event': opts.event ?? 'issues',
    };
    if (opts.sig !== undefined) headers['x-hub-signature-256'] = opts.sig;
    return new Request('http://localhost/', { method: 'POST', headers, body });
  }

  test('returns 200 on valid signature, ignores replay, and refuses bad/missing secret with 401', async () => {
    const woken: string[] = [];
    const store = createWebhookDeliveryStore(createMemoryDeliveryDb());
    const app = githubWebhookRoutes({
      getSecret: async () => secret,
      deliveryStore: store,
      coalesceWindowMs: 10,
      onRepositoryWake: (repo) => {
        woken.push(repo);
      },
    });

    const payload = JSON.stringify({
      action: 'labeled',
      issue: { number: 99, labels: [{ name: 'fake-label' }] },
      repository: { full_name: 'acme/funny' },
    });
    const sig = signGithubWebhookBody(payload, secret);

    const okRes = await app.fetch(makeReq(payload, { sig, id: 'd-1' }));
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({ ok: true, duplicate: false });

    const dupRes = await app.fetch(makeReq(payload, { sig, id: 'd-1' }));
    expect(dupRes.status).toBe(200);
    expect(await dupRes.json()).toEqual({ ok: true, duplicate: true });

    const badRes = await app.fetch(
      makeReq(payload, { sig: 'sha256=' + '0'.repeat(64), id: 'd-2' }),
    );
    expect(badRes.status).toBe(401);

    await Bun.sleep(25);
    // Only the repository name is forwarded to the watcher, never issue/label claims.
    expect(woken).toEqual(['acme/funny']);

    // No webhook secret configured -> 401
    const noSecretApp = githubWebhookRoutes({
      getSecret: async () => null,
      deliveryStore: store,
    });
    const noSecRes = await noSecretApp.fetch(makeReq(payload, { sig, id: 'd-3' }));
    expect(noSecRes.status).toBe(401);
  });

  test('a revoked authorization ends the connection of the account GitHub names', async () => {
    const revoked: string[] = [];
    const revokedBody = { action: 'revoked', sender: { id: 1234, login: 'octo' } };
    const app = githubWebhookRoutes({
      getSecret: async () => secret,
      deliveryStore: createWebhookDeliveryStore(createMemoryDeliveryDb()),
      onAuthorizationRevoked: async (account) => void revoked.push(account),
    });
    const send = (id: string, event: string, body: typeof revokedBody, sig?: string) => {
      const payload = JSON.stringify(body);
      const signature = sig ?? signGithubWebhookBody(payload, secret);
      return app.fetch(makeReq(payload, { sig: signature, id, event }));
    };
    const body = revokedBody;
    expect((await send('r-1', 'github_app_authorization', body, 'sha256=00')).status).toBe(401);
    await send('r-2', 'issues', body);
    await send('r-3', 'github_app_authorization', { ...body, action: 'other' });
    expect(revoked).toEqual([]);
    expect((await send('r-4', 'github_app_authorization', body)).status).toBe(200);
    expect(revoked).toEqual(['1234']);
  });

  test('coalesces a burst of 20 deliveries for one repository into a single wake', async () => {
    const woken: string[] = [];
    const store = createWebhookDeliveryStore(createMemoryDeliveryDb());
    const app = githubWebhookRoutes({
      getSecret: async () => secret,
      deliveryStore: store,
      coalesceWindowMs: 30,
      onRepositoryWake: (repo) => {
        woken.push(repo);
      },
    });

    const payload = JSON.stringify({ repository: { full_name: 'acme/burst' } });
    const sig = signGithubWebhookBody(payload, secret);

    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        app.fetch(makeReq(payload, { sig, id: `burst-${i}`, event: 'issues' })),
      ),
    );

    await Bun.sleep(60);
    expect(woken).toEqual(['acme/burst']);
  });
});

describe('pollIntervalForRepository', () => {
  test('polls every 5 minutes within 10 minutes of a webhook and every minute otherwise', () => {
    const now = 1_700_000_000_000;
    expect(pollIntervalForRepository(null, now)).toBe(POLL_INTERVAL_FALLBACK_MS);
    expect(pollIntervalForRepository(now - 60_000, now)).toBe(POLL_INTERVAL_WITH_WEBHOOK_MS);
    expect(pollIntervalForRepository(now - WEBHOOK_RECENT_WINDOW_MS, now)).toBe(
      POLL_INTERVAL_WITH_WEBHOOK_MS,
    );
    expect(pollIntervalForRepository(now - WEBHOOK_RECENT_WINDOW_MS - 1, now)).toBe(
      POLL_INTERVAL_FALLBACK_MS,
    );
  });
});

describe('intake entries in .funny/factory.yaml', () => {
  test('matches labels in file order, rejects duplicate labels, and reports unready flows', () => {
    const valid = validateFactoryDefinition({
      intake: [
        { label: 'ready-for-agent', flow: 'issue-to-merge' },
        { label: 'docs', flow: 'issue-to-pr' },
      ],
    });
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;

    const fallback = { label: 'ready-for-agent', flow: 'issue-to-merge' };
    expect(matchIntakeEntry(['docs'], valid.value.intake, fallback)).toEqual({
      label: 'docs',
      flow: 'issue-to-pr',
    });
    // Issue carrying both labels uses the first matching entry in file order.
    expect(matchIntakeEntry(['docs', 'ready-for-agent'], valid.value.intake, fallback)).toEqual({
      label: 'ready-for-agent',
      flow: 'issue-to-merge',
    });
    expect(matchIntakeEntry(['unrelated'], valid.value.intake, fallback)).toBeNull();

    const dup = validateFactoryDefinition({
      intake: [
        { label: 'docs', flow: 'issue-to-pr' },
        { label: 'DOCS', flow: 'issue-to-merge' },
      ],
    });
    expect(dup.ok).toBe(false);

    const errors = findUnreadyIntakeFlows(valid.value.intake ?? [], (flow) =>
      flow === 'issue-to-pr' ? { ready: false, reason: 'missing proof rules' } : { ready: true },
    );
    expect(errors).toEqual(['intake[docs] -> "issue-to-pr": missing proof rules']);
  });

  test('docs/guides/factory-definition.md documents all webhook events and valid intake YAML', () => {
    const guide = readFileSync(
      join(import.meta.dir, '../../../../../../docs/guides/factory-definition.md'),
      'utf8',
    );
    for (const event of GITHUB_APP_WEBHOOK_EVENTS) {
      expect(guide).toContain(`\`${event}\``);
    }
    const yamlMatch = /```yaml\n([\s\S]*?)```/.exec(guide);
    expect(yamlMatch).not.toBeNull();
    const parsed = parseFactoryDefinitionYaml(yamlMatch?.[1] ?? '');
    expect(parsed.ok).toBe(true);
  });
});
