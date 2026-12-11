/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * Atomic deduplication and retention store for `factory_webhook_deliveries`
 * (openspec factory-definition-and-measurement, D6).
 */

import { desc, eq, lt } from 'drizzle-orm';

import { db as defaultDb } from '../../../db/index.js';
import { factoryWebhookDeliveries } from '../../../db/schema.js';

export type WebhookDeliveryDb = typeof defaultDb;

export interface WebhookDeliveryStore {
  /**
   * Atomically record a delivery ID. Returns `true` if this is the first time
   * the ID was seen, or `false` if it was already recorded (replay).
   */
  recordDelivery(input: {
    deliveryId: string;
    repository: string | null;
    event: string;
    receivedAt?: string;
  }): Promise<boolean>;

  /** Return the ISO timestamp of the latest recorded delivery for `repository`, or null. */
  lastDeliveryAt(repository: string): Promise<string | null>;

  /** Delete delivery rows older than `cutoffIso` (weekly cleanup). */
  pruneOlderThan(cutoffIso: string): Promise<void>;
}

export function createWebhookDeliveryStore(
  db: WebhookDeliveryDb = defaultDb,
): WebhookDeliveryStore {
  return {
    async recordDelivery(input) {
      const receivedAt = input.receivedAt ?? new Date().toISOString();
      const inserted = await db
        .insert(factoryWebhookDeliveries)
        .values({
          deliveryId: input.deliveryId,
          repository: input.repository,
          event: input.event,
          receivedAt,
        })
        .onConflictDoNothing({ target: factoryWebhookDeliveries.deliveryId })
        .returning({ deliveryId: factoryWebhookDeliveries.deliveryId });
      return inserted.length > 0;
    },

    async lastDeliveryAt(repository) {
      const [row] = await db
        .select({ receivedAt: factoryWebhookDeliveries.receivedAt })
        .from(factoryWebhookDeliveries)
        .where(eq(factoryWebhookDeliveries.repository, repository))
        .orderBy(desc(factoryWebhookDeliveries.receivedAt))
        .limit(1);
      return row?.receivedAt ?? null;
    },

    async pruneOlderThan(cutoffIso) {
      await db
        .delete(factoryWebhookDeliveries)
        .where(lt(factoryWebhookDeliveries.receivedAt, cutoffIso));
    },
  };
}
