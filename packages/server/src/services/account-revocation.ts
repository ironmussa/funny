/**
 * @domain subdomain: Authentication
 * @domain subdomain-type: supporting
 * @domain type: application-service
 * @domain layer: application
 *
 * What ends with an account besides its sessions. Called by Better Auth's
 * database hooks (`lib/auth.ts`), so it covers every path that removes or bans
 * a user. The credentials are refused on their own check as well
 * (`isActiveAccount`): this ends what is already open and deletes what would
 * otherwise be left behind.
 */
import { errorMessage } from '@funny/shared/errors';
import { eq } from 'drizzle-orm';
import { ResultAsync, okAsync } from 'neverthrow';
import { z } from 'zod';

import { db } from '../db/index.js';
import {
  mcpConnections,
  personalAccessTokens,
  projectMembers,
  runnerEnrollments,
  runnerProvisionTokens,
  userProfiles,
} from '../db/schema.js';
import { audit } from '../lib/audit.js';
import { log } from '../lib/logger.js';
import { isBanActive } from './account-state.js';
import { connectionStore } from './github-app/user-connection.js';
import { removeMember } from './project-manager.js';
import { deleteRunnersOfUser, suspendRunnersOfUser } from './runner-manager.js';

/** The ban fields of an updated `user` row; the expiry is a Date or the stored text. */
const banUpdateSchema = z.object({
  id: z.string(),
  banned: z.boolean().nullable(),
  banExpires: z
    .union([z.string(), z.date()])
    .nullish()
    .transform((v) => (v instanceof Date ? v.toISOString() : (v ?? null))),
});

/** The row Better Auth hands its `user.update` hook; the admin plugin's ban fields are parsed from it. */
interface UpdatedUser {
  id: string;
}

/** Tokens issued earlier that would still register a runner for the account. */
async function revokeRegistrationTokens(userId: string): Promise<void> {
  await db
    .update(userProfiles)
    .set({
      runnerInviteTokenHash: null,
      runnerInviteTokenEnc: null,
      runnerInviteTokenExpiresAt: null,
    })
    .where(eq(userProfiles.userId, userId));
  await db.delete(runnerProvisionTokens).where(eq(runnerProvisionTokens.userId, userId));
  await db.delete(runnerEnrollments).where(eq(runnerEnrollments.approverUserId, userId));
}

function settle(
  userId: string,
  event: 'removed' | 'banned',
  work: () => Promise<number>,
): ResultAsync<void, string> {
  return ResultAsync.fromPromise(work(), errorMessage)
    .map((runners) =>
      audit({
        action: 'user.access_revoked',
        actorId: null,
        detail: `Runner access ended: account ${event}`,
        meta: { userId, event, runners },
      }),
    )
    .mapErr((error) => {
      log.error('Could not end every access of an account', {
        namespace: 'auth',
        userId,
        event,
        error,
      });
      return error;
    });
}

/** The account is gone: its runners, registration and API tokens, GitHub connection, MCP sign-ins and memberships go too. */
export function revokeRemovedAccount(userId: string): ResultAsync<void, string> {
  return settle(userId, 'removed', async () => {
    const runners = await deleteRunnersOfUser(userId);
    await revokeRegistrationTokens(userId);
    await db.delete(personalAccessTokens).where(eq(personalAccessTokens.userId, userId));
    await connectionStore.remove(userId);
    await db.delete(mcpConnections).where(eq(mcpConnections.userId, userId));
    const memberships = await db
      .select({ projectId: projectMembers.projectId })
      .from(projectMembers)
      .where(eq(projectMembers.userId, userId));
    for (const { projectId } of memberships) await removeMember(projectId, userId);
    return runners;
  });
}

/**
 * After any update of a `user` row. When it is banned now, its runners lose
 * their open sessions and are refused while the ban holds, but keep their rows
 * and project bindings, since a ban can be lifted.
 */
export function suspendIfBanned(updated: UpdatedUser): ResultAsync<void, string> {
  const row = banUpdateSchema.safeParse(updated);
  if (!row.success || !isBanActive(row.data)) return okAsync(undefined);
  const userId = row.data.id;
  return settle(userId, 'banned', async () => {
    const runners = await suspendRunnersOfUser(userId);
    await revokeRegistrationTokens(userId);
    return runners;
  });
}
