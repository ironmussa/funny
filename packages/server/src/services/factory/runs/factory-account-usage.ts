/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * The last 5-hour usage reported of each provider login a member's agents use
 * (issue #799). A member's own runner sends it on `agent:account` while an agent
 * runs, and the LLM proxy reads it from the answers to a sandbox's agents; the
 * server keeps one row per member, provider and execution profile, and an issue
 * factory admits nothing new while its member's reading is at the factory's
 * threshold. The only writer of `factory_account_usage`.
 *
 * Only the `five_hour` window is kept: weekly, per-model and extra usage never
 * hold a factory. The provider's usage call is experimental, so whatever does
 * not read as a usage is left out, and nothing here ever fails the event.
 */

import { errorMessage } from '@funny/shared/errors';
import type { JsonValue } from '@funny/shared/json';
import { and, eq, lte } from 'drizzle-orm';
import { ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { db } from '../../../db/index.js';
import { factoryAccountUsage } from '../../../db/schema.js';
import { log } from '../../../lib/logger.js';

/** The thread event that carries the login and its usage. */
export const ACCOUNT_EVENT = 'agent:account';

const FIVE_HOUR_WINDOW = 'five_hour';

export interface AccountUsageReading {
  provider: string;
  /** The execution profile that names the login, or null: the runner's default login. */
  profileId: string | null;
  /** Percent of the 5-hour window used, or null when the provider did not say. */
  utilization: number | null;
  /** ISO 8601, or null when unknown. */
  resetsAt: string | null;
  /** When the runner read it (ISO 8601). */
  readAt: string;
}

const identifier = z.string().min(1).max(200);

const accountEventSchema = z.object({
  provider: identifier,
  profileId: identifier.nullish(),
  usage: z.object({ windows: z.array(z.unknown()) }),
});

const windowKeySchema = z.object({ key: z.string() });

const fiveHourSchema = z.object({
  utilization: z.number().finite().min(0).nullish(),
  resetsAt: z
    .string()
    .refine((text) => !Number.isNaN(Date.parse(text)))
    .transform((text) => new Date(text).toISOString())
    .nullish(),
});

/** When an event happened, as the wire says it. */
interface WireTime {
  seconds?: string | number | bigint;
  nanos?: number;
}

/** The event's own time (it may be replayed late), never later than now. */
function readTime(occurredAt: WireTime | undefined, now: Date): string {
  const at = Number(occurredAt?.seconds ?? 0) * 1000 + Math.floor((occurredAt?.nanos ?? 0) / 1e6);
  return new Date(at > 0 && at < now.getTime() ? at : now.getTime()).toISOString();
}

/**
 * The reading of an `agent:account` event, or null when it carries none: a
 * login without usage, or a payload that does not read as one. A usage without
 * a 5-hour window is a reading of an unknown utilization, which holds nothing.
 */
function parseAccountUsage(
  data: JsonValue | undefined,
): Omit<AccountUsageReading, 'readAt'> | null {
  const event = accountEventSchema.safeParse(data);
  if (!event.success) return null;
  const { provider, profileId, usage } = event.data;
  const found = usage.windows.find(
    (window) => windowKeySchema.safeParse(window).data?.key === FIVE_HOUR_WINDOW,
  );
  const window = fiveHourSchema.safeParse(found ?? {});
  if (!window.success) return null;
  return {
    provider,
    profileId: profileId ?? null,
    utilization: window.data.utilization ?? null,
    resetsAt: window.data.resetsAt ?? null,
  };
}

/**
 * Keep the usage an `agent:account` event of `userId`'s runner reports, unless a
 * newer reading of the same login is stored. Never rejects: a reading that
 * cannot be stored is logged, and the factory admits as without one.
 */
export async function recordAccountUsage(
  userId: string,
  data: JsonValue | undefined,
  occurredAt?: WireTime,
  now: Date = new Date(),
): Promise<void> {
  try {
    const reading = parseAccountUsage(data);
    if (!reading) return;
    const t = factoryAccountUsage;
    const { provider, profileId, utilization, resetsAt } = reading;
    const values = { utilization, resetsAt, readAt: readTime(occurredAt, now) };
    await db
      .insert(t)
      .values({ userId, provider, profileId: profileId ?? '', ...values })
      .onConflictDoUpdate({
        target: [t.userId, t.provider, t.profileId],
        set: values,
        setWhere: lte(t.readAt, values.readAt),
      });
  } catch (error) {
    log.warn('An account usage reading could not be stored', {
      namespace: 'factory',
      userId,
      error: errorMessage(error),
    });
  }
}

/**
 * Drop a member's readings of a provider: they said by hand that its limit is
 * over (Resume now), so what was read before is not true any more. The next
 * reading counts again. Never rejects.
 */
export async function forgetAccountUsage(key: { userId: string; provider: string }): Promise<void> {
  const t = factoryAccountUsage;
  try {
    await db.delete(t).where(and(eq(t.userId, key.userId), eq(t.provider, key.provider)));
  } catch (error) {
    log.warn('An account usage reading could not be removed', {
      namespace: 'factory',
      userId: key.userId,
      error: errorMessage(error),
    });
  }
}

/** The last reading of each login of a member. */
export function accountUsageOf(
  userId: string,
): ResultAsync<AccountUsageReading[], { kind: 'storage'; message: string }> {
  const t = factoryAccountUsage;
  return ResultAsync.fromPromise(
    Promise.resolve(db.select().from(t).where(eq(t.userId, userId))),
    (cause) => ({ kind: 'storage' as const, message: errorMessage(cause) }),
  ).map((rows) =>
    rows.map(({ provider, profileId, utilization, resetsAt, readAt }) => ({
      provider,
      profileId: profileId || null,
      utilization,
      resetsAt,
      readAt,
    })),
  );
}
