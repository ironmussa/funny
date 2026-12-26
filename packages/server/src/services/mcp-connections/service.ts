/**
 * @domain subdomain: Extensions
 * @domain subdomain-type: generic
 * @domain type: application-service
 * @domain layer: application
 *
 * Who may use a sign-in to an MCP server, and who renews it (openspec
 * mcp-sign-in-for-every-agent, D5). A thread's agent uses the sign-ins of the
 * thread's OWNER in the thread's project, through the owner's own runner, while
 * the owner holds `steer`. The server never contacts the MCP server or its
 * authorization server: their addresses come from third parties.
 */

import { errorMessage } from '@funny/shared/errors';
import { mayCarryCredentials } from '@funny/shared/lib/network-address';
import type { McpConnectionValue, McpTokenValue } from '@funny/shared/runner-data-operations';
import { eq } from 'drizzle-orm';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { db } from '../../db/index.js';
import { threads } from '../../db/schema.js';
import { audit } from '../../lib/audit.js';
import { decrypt } from '../../lib/crypto.js';
import { requireProjectAccess } from '../project-access.js';
import {
  createMcpConnectionStore,
  type McpConnectionRow,
  type McpConnectionStore,
  type McpSignIn,
} from './store.js';

/** A token with less than this left is renewed before it is used. */
const RENEW_BEFORE_MS = 5 * 60 * 1000;

export interface McpConnectionError {
  kind: 'refused' | 'invalid' | 'storage';
  message: string;
}

/** The runner that asks, from its authenticated session, and the thread it asks for. */
export interface McpAsker {
  threadId: string;
  runnerId: string;
  runnerOwnerId: string;
}

export interface McpTokenRequest extends McpAsker {
  connectionId: string;
  /** The token the MCP server answered 401 to. */
  refusedTokenHash?: string;
  /** That token had just been renewed: another renewal would not help. */
  renewed: boolean;
}

export type McpRenewalResult = McpAsker & {
  connectionId: string;
  leaseId: string;
  outcome: 'renewed' | 'refused' | 'unreachable';
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: string;
};

export interface McpConnectionsDeps {
  store: McpConnectionStore;
  now?: () => number;
  newLeaseId?: () => string;
}

const storage = (cause: unknown): McpConnectionError => ({
  kind: 'storage',
  message: errorMessage(cause),
});
const refusal = (message: string): McpConnectionError => ({ kind: 'refused', message });
const stored = <T>(work: Promise<T>) => ResultAsync.fromPromise(work, storage);

export function createMcpConnections(deps: McpConnectionsDeps) {
  const { store } = deps;
  const now = deps.now ?? Date.now;
  const newLeaseId = deps.newLeaseId ?? (() => crypto.randomUUID());

  const requireSteer = (userId: string, projectId: string) => {
    const refused = () => refusal('the user cannot start work in this project');
    return requireProjectAccess<McpConnectionError>(userId, projectId, 'steer', {
      storage,
      notFound: refused,
      forbidden: refused,
    });
  };

  const refuse = (
    asker: Omit<McpAsker, 'threadId'>,
    meta: Record<string, string>,
    error: McpConnectionError,
  ) => {
    if (error.kind === 'refused') {
      audit({
        action: 'mcp.connection_refused',
        actorId: asker.runnerOwnerId,
        detail: `MCP sign-ins refused: ${error.message}`,
        meta: { runnerId: asker.runnerId, ...meta },
      });
    }
    return errAsync<never, McpConnectionError>(error);
  };

  /** The owner and project the asker's thread stands for, or the refusal. */
  function scopeOf(
    asker: McpAsker,
  ): ResultAsync<{ userId: string; projectId: string }, McpConnectionError> {
    return stored(
      db
        .select({
          userId: threads.userId,
          projectId: threads.projectId,
          readOnly: threads.readOnly,
        })
        .from(threads)
        .where(eq(threads.id, asker.threadId)),
    )
      .andThen(([thread]) => {
        if (!thread) return errAsync(refusal('thread not found'));
        if (thread.userId !== asker.runnerOwnerId) {
          return errAsync(refusal('runner does not belong to the thread owner'));
        }
        const { userId, projectId } = thread;
        if (!projectId) return errAsync(refusal('the thread has no project'));
        if (thread.readOnly) return errAsync(refusal('the thread is read-only'));
        return requireSteer(userId, projectId).map(() => ({ userId, projectId }));
      })
      .orElse((error) => refuse(asker, { threadId: asker.threadId }, error));
  }

  /** The sign-in, when it is of the thread's owner and project; null when it is gone. */
  function connectionOf(
    asker: McpAsker & { connectionId: string },
  ): ResultAsync<McpConnectionRow | null, McpConnectionError> {
    return scopeOf(asker).andThen(({ userId, projectId }) =>
      stored(store.get(asker.connectionId)).andThen((row) => {
        if (!row || (row.userId === userId && row.projectId === projectId)) return okAsync(row);
        return refuse(
          asker,
          { threadId: asker.threadId, connectionId: row.id },
          refusal('the sign-in is not of this thread'),
        );
      }),
    );
  }

  const ended = (row: McpConnectionRow, why: string) =>
    audit({
      action: 'mcp.connection_ended',
      actorId: null,
      detail: `MCP sign-in ended: ${why}`,
      meta: { userId: row.userId, projectId: row.projectId, connectionId: row.id },
    });

  /** End it; when it was renewed or replaced meanwhile, the caller asks again. */
  async function endToken(
    row: McpConnectionRow,
    version: string,
    why: string,
  ): Promise<McpTokenValue> {
    if (!(await store.tokenEnded(row.id, version))) return { status: 'wait' };
    ended(row, why);
    return { status: 'ended' };
  }

  /** Give the caller the renewal, or say what to do while another runner has it. */
  async function renewOrWait(
    row: McpConnectionRow,
    version: string,
    refreshToken: string,
    /** The current token, while it still works. */
    token: string | undefined,
  ): Promise<McpTokenValue> {
    const { serverUrl } = row;
    const leaseId = newLeaseId();
    if (await store.takeLease(row.id, version, leaseId)) {
      const clientSecret = row.clientSecretEnc ? decrypt(row.clientSecretEnc) : null;
      return {
        status: 'renew',
        serverUrl,
        ...(token && { token }),
        renewal: {
          leaseId,
          refreshToken,
          tokenEndpoint: row.tokenEndpoint,
          clientId: row.clientId,
          ...(clientSecret && { clientSecret }),
          resource: row.resource,
        },
      };
    }
    // Another runner is renewing, or could not a moment ago.
    if (token) return { status: 'token', serverUrl, token };
    const current = await store.get(row.id);
    const failed = current?.accessTokenEnc === version && !current.leaseId;
    return { status: failed ? 'unreachable' : 'wait' };
  }

  async function decide(
    row: McpConnectionRow | null,
    request: McpTokenRequest,
  ): Promise<McpTokenValue> {
    const version = row?.accessTokenEnc;
    if (!row || row.state !== 'active' || !version) return { status: 'ended' };
    // Only a lost keyring gets here: the member signs in again.
    const token = decrypt(version);
    if (!token) return endToken(row, version, 'its stored token cannot be read');

    const refused = request.refusedTokenHash === row.accessTokenHash;
    const msLeft = row.accessExpiresAt ? Date.parse(row.accessExpiresAt) - now() : Infinity;
    const works = !refused && msLeft > 0;
    if (refused && request.renewed) {
      return endToken(row, version, 'the server refused a token that was just renewed');
    }
    const refreshToken = row.refreshTokenEnc ? decrypt(row.refreshTokenEnc) : null;
    if (works && (msLeft > RENEW_BEFORE_MS || !refreshToken)) {
      return { status: 'token', serverUrl: row.serverUrl, token };
    }
    if (!refreshToken) return endToken(row, version, 'its token is over and cannot be renewed');
    return renewOrWait(row, version, refreshToken, works ? token : undefined);
  }

  async function settle(row: McpConnectionRow, result: McpRenewalResult): Promise<boolean> {
    const { leaseId, outcome, accessToken } = result;
    if (outcome === 'unreachable') return store.unreachable(row.id, leaseId);
    if (outcome === 'renewed' && accessToken) {
      return store.renewed(row.id, leaseId, {
        accessToken,
        refreshToken: result.refreshToken || null,
        expiresAt: result.expiresAt || null,
      });
    }
    const stopped = await store.renewalRefused(row.id, leaseId);
    if (stopped) ended(row, 'the authorization server refused to renew it');
    return stopped;
  }

  return {
    /** The sign-ins the thread's agent is offered. */
    listForThread(asker: McpAsker): ResultAsync<McpConnectionValue[], McpConnectionError> {
      return scopeOf(asker)
        .andThen(({ userId, projectId }) => stored(store.list(userId, projectId)))
        .map((rows) =>
          rows
            .filter((row) => row.state === 'active')
            .map(({ id, serverName, serverUrl }) => ({ id, serverName, serverUrl })),
        );
    },

    /** The token for one request to the MCP server, or what to do to get one. */
    tokenFor(request: McpTokenRequest): ResultAsync<McpTokenValue, McpConnectionError> {
      return connectionOf(request).andThen((row) => stored(decide(row, request)));
    },

    /** What came of a renewal; false when its lease is no longer the current one. */
    settleRenewal(result: McpRenewalResult): ResultAsync<boolean, McpConnectionError> {
      if (result.outcome === 'renewed' && !result.accessToken) {
        return errAsync({ kind: 'invalid', message: 'A renewal needs its access token' });
      }
      return connectionOf(result).andThen((row) =>
        row ? stored(settle(row, result)) : okAsync(false),
      );
    },

    /** The runner's user signed in to a server of the project. */
    signedIn(
      asker: Omit<McpAsker, 'threadId'>,
      signIn: McpSignIn,
    ): ResultAsync<string, McpConnectionError> {
      const userId = asker.runnerOwnerId;
      const { projectId, serverName } = signIn;
      if (!mayCarryCredentials(signIn.serverUrl) || !mayCarryCredentials(signIn.tokenEndpoint)) {
        return errAsync({ kind: 'invalid', message: 'The sign-in needs https addresses' });
      }
      return (
        requireSteer(userId, projectId)
          .orElse((error) => refuse(asker, { projectId }, error))
          .andThen(() => stored(store.signedIn(userId, signIn)))
          // A member removed meanwhile: their rows were deleted before this one was written.
          .andThen((id) =>
            requireSteer(userId, projectId)
              .map(() => id)
              .orElse((error) =>
                stored(store.signOut(userId, projectId, id)).andThen(() =>
                  refuse(asker, { projectId }, error),
                ),
              ),
          )
          .map((id) => {
            audit({
              action: 'mcp.signed_in',
              actorId: userId,
              detail: `Signed in to MCP server ${serverName}`,
              meta: { projectId, connectionId: id, renewable: signIn.refreshToken !== null },
            });
            return id;
          })
      );
    },

    /** The member's own sign-ins in the project, for their settings. */
    list(userId: string, projectId: string): ResultAsync<McpConnectionRow[], McpConnectionError> {
      return stored(store.list(userId, projectId));
    },

    /** Whether there was such a sign-in of this member. */
    signOut(
      userId: string,
      projectId: string,
      id: string,
    ): ResultAsync<boolean, McpConnectionError> {
      return stored(store.signOut(userId, projectId, id)).map((row) => {
        if (row) {
          audit({
            action: 'mcp.signed_out',
            actorId: userId,
            detail: `Signed out of MCP server ${row.serverName}`,
            meta: { projectId, connectionId: id },
          });
        }
        return row !== null;
      });
    },
  };
}

/** Production: the database. */
export const mcpConnectionsService = createMcpConnections({ store: createMcpConnectionStore() });
