/**
 * @domain subdomain: Extensions
 * @domain subdomain-type: generic
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * Members' sign-ins to the MCP servers of a project (openspec
 * mcp-sign-in-for-every-agent, D4). The only writer of `mcp_connections`, but
 * for the deletes that follow a removed member or account. Every change of a
 * stored sign-in is a compare-and-set (docs/architecture/state-machines.md) on
 * its state and on the lease or the version it was decided on. The version is
 * the encrypted access token: a new nonce makes it differ at each sign-in and
 * renewal, also when the server gives the same token again.
 *
 * | From         | Event                                         | To        |
 * |--------------|-----------------------------------------------|-----------|
 * | any, or none | the member signed in                          | `active`  |
 * | `active`     | the authorization server renewed the token    | `active`  |
 * | `active`     | it refused to renew it                        | `ended`   |
 * | `active`     | the token was refused and cannot be renewed   | `ended`   |
 * | any          | sign-out, member, account or project removed  | (deleted) |
 *
 * A renewal is done under a lease: one runner asks, the others wait. A lease
 * without a holder (`lease_until` alone) says that a renewal just failed to
 * reach the authorization server, so nobody asks again until it lapses.
 */

import { createHash } from 'node:crypto';

import { and, asc, eq, isNull, lt, or, sql, type SQL } from 'drizzle-orm';

import { db } from '../../db/index.js';
import { mcpConnections } from '../../db/schema.js';
import { encrypt } from '../../lib/crypto.js';

type McpConnectionState = 'active' | 'ended';
export type McpConnectionRow = typeof mcpConnections.$inferSelect;

/** How long a runner may take to renew before another one may try. */
export const LEASE_MS = 30_000;
/** How long nobody asks an authorization server that could not be reached. */
export const COOLDOWN_MS = 15_000;

export interface McpTokens {
  accessToken: string;
  /** Null when the server gave none: the sign-in lasts as long as its token. */
  refreshToken: string | null;
  /** ISO 8601, or null when the server stated no expiry. */
  expiresAt: string | null;
}

export interface McpSignIn extends McpTokens {
  projectId: string;
  serverName: string;
  serverUrl: string;
  resource: string;
  tokenEndpoint: string;
  clientId: string;
  clientSecret: string | null;
  scope: string | null;
}

export const mcpTokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

const NO_LEASE = { leaseId: null, leaseUntil: null };

const accessColumns = (tokens: McpTokens) => ({
  accessTokenEnc: encrypt(tokens.accessToken),
  accessTokenHash: mcpTokenHash(tokens.accessToken),
  accessExpiresAt: tokens.expiresAt,
  ...NO_LEASE,
});

/** An ended sign-in keeps what it was for, never a credential. */
const NO_CREDENTIALS = {
  accessTokenEnc: null,
  accessTokenHash: null,
  accessExpiresAt: null,
  refreshTokenEnc: null,
  clientSecretEnc: null,
  ...NO_LEASE,
};

export function createMcpConnectionStore(
  now: () => number = Date.now,
  newId: () => string = () => crypto.randomUUID(),
) {
  const t = mcpConnections;
  const stamp = (offsetMs = 0) => new Date(now() + offsetMs).toISOString();

  /** Change an `active` sign-in that still matches `where`; whether one did. */
  async function change(where: SQL | undefined, set: Partial<McpConnectionRow>): Promise<boolean> {
    const rows = await db
      .update(t)
      .set({ ...set, updatedAt: stamp() })
      .where(and(where, eq(t.state, 'active' satisfies McpConnectionState)))
      .returning({ id: t.id });
    return rows.length > 0;
  }

  const held = (id: string, leaseId: string) => and(eq(t.id, id), eq(t.leaseId, leaseId));
  const ended = { ...NO_CREDENTIALS, state: 'ended' satisfies McpConnectionState };

  return {
    async get(id: string): Promise<McpConnectionRow | null> {
      const [row] = await db.select().from(t).where(eq(t.id, id));
      return row ?? null;
    },

    list(userId: string, projectId: string): Promise<McpConnectionRow[]> {
      return db
        .select()
        .from(t)
        .where(and(eq(t.userId, userId), eq(t.projectId, projectId)))
        .orderBy(asc(t.serverName));
    },

    /**
     * The member signed in: it takes the place of their earlier sign-in to that
     * server. One to another address gets a new id, so an agent that was given
     * the earlier one is not moved to the new address.
     */
    async signedIn(userId: string, signIn: McpSignIn): Promise<string> {
      const { projectId, serverName, clientSecret, refreshToken } = signIn;
      const at = stamp();
      const row = {
        serverUrl: signIn.serverUrl,
        resource: signIn.resource,
        tokenEndpoint: signIn.tokenEndpoint,
        clientId: signIn.clientId,
        clientSecretEnc: clientSecret ? encrypt(clientSecret) : null,
        scope: signIn.scope,
        state: 'active' satisfies McpConnectionState,
        ...accessColumns(signIn),
        refreshTokenEnc: refreshToken ? encrypt(refreshToken) : null,
        updatedAt: at,
      };
      const id = newId();
      const sameServer = sql<string>`CASE WHEN ${t.serverUrl} = ${row.serverUrl} THEN ${t.id} ELSE ${id} END`;
      const [saved] = await db
        .insert(t)
        .values({ id, userId, projectId, serverName, createdAt: at, ...row })
        .onConflictDoUpdate({
          target: [t.userId, t.projectId, t.serverName],
          set: { ...row, id: sameServer },
        })
        .returning({ id: t.id });
      return saved.id;
    },

    /** Take the right to renew `version`; false while another runner has it, or it is past. */
    takeLease(id: string, version: string, leaseId: string): Promise<boolean> {
      const free = or(isNull(t.leaseUntil), lt(t.leaseUntil, stamp()));
      return change(and(eq(t.id, id), eq(t.accessTokenEnc, version), free), {
        leaseId,
        leaseUntil: stamp(LEASE_MS),
      });
    },

    /** The authorization server could not be asked: nobody asks it for a while. */
    async unreachable(id: string, leaseId: string): Promise<boolean> {
      return change(held(id, leaseId), { leaseId: null, leaseUntil: stamp(COOLDOWN_MS) });
    },

    /** New tokens; a server that sends no new refresh token goes on with the old one. */
    async renewed(id: string, leaseId: string, tokens: McpTokens): Promise<boolean> {
      return change(held(id, leaseId), {
        ...accessColumns(tokens),
        ...(tokens.refreshToken && { refreshTokenEnc: encrypt(tokens.refreshToken) }),
      });
    },

    async renewalRefused(id: string, leaseId: string): Promise<boolean> {
      return change(held(id, leaseId), ended);
    },

    /** The token of `version` is of no more use; a sign-in renewed since is left alone. */
    async tokenEnded(id: string, version: string): Promise<boolean> {
      return change(and(eq(t.id, id), eq(t.accessTokenEnc, version)), ended);
    },

    /** Forget the member's own sign-in; the row that was there. */
    async signOut(userId: string, projectId: string, id: string): Promise<McpConnectionRow | null> {
      const [row] = await db
        .delete(t)
        .where(and(eq(t.id, id), eq(t.userId, userId), eq(t.projectId, projectId)))
        .returning();
      return row ?? null;
    },
  };
}

export type McpConnectionStore = ReturnType<typeof createMcpConnectionStore>;
