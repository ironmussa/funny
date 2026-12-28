/**
 * @domain subdomain: Runner Infrastructure
 * @domain subdomain-type: supporting
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * Users' connections to GitHub through the deployment's App (openspec
 * github-app-one-click-connect, D3). The only writer of `github_connections`
 * and `github_install_requests`. Every change of a stored connection is a
 * compare-and-set (docs/architecture/state-machines.md): on its state, and on
 * the token it was decided on, so an answer about an old token never ends or
 * overwrites a newer connection.
 *
 * | From                 | Event                               | To        |
 * |----------------------|-------------------------------------|-----------|
 * | any, or none         | the user authorized the App         | `active`  |
 * | `active`             | GitHub renewed the tokens           | `active`  |
 * | `active`             | GitHub refused to renew them        | `expired` |
 * | `active`             | GitHub refused the access token     | `revoked` |
 * | `active`/`expired`   | GitHub said the user revoked it     | `revoked` |
 * | any                  | disconnect, account or App removed  | (deleted) |
 *
 * A renewal is done under a lease, since a refresh token works once: the
 * process that takes it asks GitHub, the others wait for the stored result.
 */

import { createHash } from 'node:crypto';

import { and, eq, inArray, isNull, lt, ne, or, type SQL } from 'drizzle-orm';

import { db } from '../../db/index.js';
import { githubConnections, githubInstallRequests } from '../../db/schema.js';
import { encrypt } from '../../lib/crypto.js';

export type ConnectionState = 'active' | 'expired' | 'revoked';

/** Each change of a stored connection: the states it may start from, and where it ends. */
export const CONNECTION_TRANSITIONS = {
  renew: { from: ['active'], to: 'active' },
  renewalRefused: { from: ['active'], to: 'expired' },
  tokenRefused: { from: ['active'], to: 'revoked' },
  revokedOnGithub: { from: ['active', 'expired'], to: 'revoked' },
} as const satisfies Record<string, { from: readonly ConnectionState[]; to: ConnectionState }>;

type Transition = keyof typeof CONNECTION_TRANSITIONS;

/** What GitHub grants when a user authorizes the App or a renewal succeeds. */
export interface UserTokens {
  accessToken: string;
  /** ISO 8601, or null when the token does not expire. */
  accessExpiresAt: string | null;
  refreshToken: string | null;
  refreshExpiresAt: string | null;
}

export interface GithubIdentity {
  githubUserId: string;
  login: string;
}

export type ConnectionRow = typeof githubConnections.$inferSelect;

/** How long a process may take to renew before another one may try. */
export const LEASE_MS = 30_000;

const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

const storedTokens = (tokens: UserTokens) => ({
  accessTokenEnc: encrypt(tokens.accessToken),
  accessTokenHash: tokenHash(tokens.accessToken),
  accessExpiresAt: tokens.accessExpiresAt,
  refreshTokenEnc: tokens.refreshToken ? encrypt(tokens.refreshToken) : null,
  refreshExpiresAt: tokens.refreshExpiresAt,
  leaseId: null,
  leaseUntil: null,
});

/** An ended connection keeps who it was, never a credential. */
const NO_TOKENS = {
  accessTokenEnc: null,
  accessTokenHash: null,
  accessExpiresAt: null,
  refreshTokenEnc: null,
  refreshExpiresAt: null,
  leaseId: null,
  leaseUntil: null,
};

export function createConnectionStore(now: () => number = Date.now) {
  const t = githubConnections;
  const stamp = (offsetMs = 0) => new Date(now() + offsetMs).toISOString();

  /** No process is renewing the tokens: a lease nobody gave back ends by itself. */
  const leaseFree = () => or(isNull(t.leaseUntil), lt(t.leaseUntil, stamp()));

  /** Apply `transition` to the rows of `where` in one of its legal states; the users moved. */
  async function move(
    transition: Transition,
    where: SQL | undefined,
    changes: Partial<ConnectionRow>,
  ): Promise<string[]> {
    const { from, to } = CONNECTION_TRANSITIONS[transition];
    const rows = await db
      .update(t)
      .set({ ...changes, state: to, updatedAt: stamp() })
      .where(and(where, inArray(t.state, [...from])))
      .returning({ userId: t.userId });
    return rows.map((row) => row.userId);
  }

  return {
    async get(userId: string): Promise<ConnectionRow | null> {
      const [row] = await db.select().from(t).where(eq(t.userId, userId));
      return row ?? null;
    },

    /** The user authorized the App: a new connection takes the place of any other. */
    async connect(
      userId: string,
      appId: string,
      identity: GithubIdentity,
      tokens: UserTokens,
    ): Promise<void> {
      const at = stamp();
      const row = {
        appId,
        ...identity,
        state: 'active' satisfies ConnectionState,
        ...storedTokens(tokens),
        connectedAt: at,
        updatedAt: at,
      };
      await db
        .insert(t)
        .values({ userId, ...row })
        .onConflictDoUpdate({ target: t.userId, set: row });
    },

    /** Take the right to renew the token `hash` names; false while another process has it. */
    async takeLease(userId: string, hash: string, leaseId: string): Promise<boolean> {
      const rows = await db
        .update(t)
        .set({ leaseId, leaseUntil: stamp(LEASE_MS) })
        .where(
          and(
            eq(t.userId, userId),
            eq(t.accessTokenHash, hash),
            inArray(t.state, [...CONNECTION_TRANSITIONS.renew.from]),
            leaseFree(),
          ),
        )
        .returning({ userId: t.userId });
      return rows.length > 0;
    },

    /** Give the lease back without a result: GitHub could not be asked. */
    async releaseLease(userId: string, leaseId: string): Promise<void> {
      await db
        .update(t)
        .set({ leaseId: null, leaseUntil: null })
        .where(and(eq(t.userId, userId), eq(t.leaseId, leaseId)));
    },

    async renewed(userId: string, leaseId: string, tokens: UserTokens): Promise<boolean> {
      const mine = and(eq(t.userId, userId), eq(t.leaseId, leaseId));
      return (await move('renew', mine, storedTokens(tokens))).length > 0;
    },

    async renewalRefused(userId: string, leaseId: string): Promise<boolean> {
      const mine = and(eq(t.userId, userId), eq(t.leaseId, leaseId));
      return (await move('renewalRefused', mine, NO_TOKENS)).length > 0;
    },

    /**
     * GitHub refused this access token. A connection renewed since is left alone, and so
     * is one that is being renewed: GitHub ends the old token as it grants the new one, so
     * this refusal may only mean that. The renewal says whether the connection is over.
     */
    tokenRefused(accessToken: string): Promise<string[]> {
      const unrenewed = and(eq(t.accessTokenHash, tokenHash(accessToken)), leaseFree());
      return move('tokenRefused', unrenewed, NO_TOKENS);
    },

    /** GitHub said this account revoked its authorization of the App. */
    revokedOnGithub(appId: string, githubUserId: string): Promise<string[]> {
      const theirs = and(eq(t.appId, appId), eq(t.githubUserId, githubUserId));
      return move('revokedOnGithub', theirs, NO_TOKENS);
    },

    /** Forget the user's connection and what it waited for; whether there was one. */
    async remove(userId: string): Promise<boolean> {
      const rows = await db.delete(t).where(eq(t.userId, userId)).returning({ userId: t.userId });
      await db.delete(githubInstallRequests).where(eq(githubInstallRequests.userId, userId));
      return rows.length > 0;
    },

    /** Forget every connection but those through `appId` (null: every one). */
    async removeOtherApps(appId: string | null): Promise<void> {
      await db.delete(t).where(appId === null ? undefined : ne(t.appId, appId));
      if (appId === null) await db.delete(githubInstallRequests);
    },

    /** The user asked an organization's owner to install the App for `repo`. */
    async installRequested(userId: string, repo: string): Promise<void> {
      await db
        .insert(githubInstallRequests)
        .values({ userId, repo, requestedAt: stamp() })
        .onConflictDoNothing();
    },

    async installPending(userId: string, repo: string): Promise<boolean> {
      const rows = await db
        .select({ repo: githubInstallRequests.repo })
        .from(githubInstallRequests)
        .where(and(eq(githubInstallRequests.userId, userId), eq(githubInstallRequests.repo, repo)));
      return rows.length > 0;
    },

    /** The App reaches `repo` now, or the user tries again. */
    async installSettled(userId: string, repo: string): Promise<void> {
      await db
        .delete(githubInstallRequests)
        .where(and(eq(githubInstallRequests.userId, userId), eq(githubInstallRequests.repo, repo)));
    },
  };
}

export type ConnectionStore = ReturnType<typeof createConnectionStore>;
