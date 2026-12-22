/**
 * @domain subdomain: Authentication
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 *
 * Whether an account may still be used. Better Auth ends the sessions of a
 * removed or banned user; every OTHER credential of that user (runner tokens,
 * invite tokens, enrollments) must ask here before it is accepted.
 */
import { eq } from 'drizzle-orm';

import { db } from '../db/index.js';
import { user } from '../db/schema.js';

/** The ban columns of a `user` row. */
export interface BanColumns {
  banned: boolean | null;
  banExpires: string | null;
}

/** A ban holds until it expires; one without an expiry holds until it is lifted. */
export function isBanActive({ banned, banExpires }: BanColumns, now = Date.now()): boolean {
  if (!banned) return false;
  // An unreadable expiry keeps the ban.
  return !banExpires || !(Date.parse(banExpires) <= now);
}

/** Whether `userId` names an account that exists and is not banned. */
export async function isActiveAccount(userId: string | null | undefined): Promise<boolean> {
  if (!userId) return false;
  const [row] = await db
    .select({ banned: user.banned, banExpires: user.banExpires })
    .from(user)
    .where(eq(user.id, userId));
  return !!row && !isBanActive(row);
}
