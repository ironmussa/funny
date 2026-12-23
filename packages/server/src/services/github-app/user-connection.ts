/**
 * @domain subdomain: Runner Infrastructure
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 *
 * A user's own access token through the deployment's App (openspec
 * github-app-one-click-connect): kept fresh while GitHub allows it, ended when
 * GitHub says so. The token is for this server's own questions about what the
 * user may do. It is never handed to a runner: renewing it would end the copy a
 * running agent holds, and a sandbox must never have it.
 */

import { sleep } from '@funny/shared/async';
import { nanoid } from 'nanoid';

import { audit } from '../../lib/audit.js';
import { decrypt } from '../../lib/crypto.js';
import { log } from '../../lib/logger.js';
import {
  canConnectUsers,
  loadGithubAppConfig,
  sqlSettingsStore,
  type ConnectableGithubApp,
} from './app-config.js';
import { createConnectionStore, type ConnectionRow, type ConnectionStore } from './connections.js';
import { createUserAuthorization, type UserAuthorization } from './user-authorization.js';

/** An access token with less than this left is renewed before it is used. */
const RENEW_BEFORE_MS = 5 * 60 * 1000;
/** How often a process that waits for another one's renewal looks at the row. */
const WAIT_MS = 200;

export interface UserConnectionDeps {
  store: ConnectionStore;
  authorization: Pick<UserAuthorization, 'refresh'>;
  /** The connected App when users can connect through it, else null. */
  app: () => Promise<ConnectableGithubApp | null>;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}

/** The connection when it is active, through this App, and holds a token. */
function usableRow(row: ConnectionRow | null, app: ConnectableGithubApp) {
  if (row?.state !== 'active' || row.appId !== app.appId || !row.accessTokenHash) return null;
  return { ...row, accessTokenHash: row.accessTokenHash };
}

export function createUserConnections(deps: UserConnectionDeps) {
  const now = deps.now ?? Date.now;
  const wait = deps.wait ?? sleep;

  const msLeft = (row: ConnectionRow) =>
    row.accessExpiresAt === null ? Infinity : Date.parse(row.accessExpiresAt) - now();

  /** The stored token while it still works, whoever failed to renew it. */
  const tokenOf = (row: ConnectionRow): string | null =>
    row.accessTokenEnc && msLeft(row) > 0 ? decrypt(row.accessTokenEnc) : null;

  const ended = (userId: string, why: string) =>
    audit({
      action: 'github.connection_ended',
      actorId: null,
      detail: `GitHub connection ended: ${why}`,
      meta: { userId },
    });

  async function renew(
    app: ConnectableGithubApp,
    row: ConnectionRow,
    leaseId: string,
  ): Promise<string | null> {
    const refreshToken = row.refreshTokenEnc ? decrypt(row.refreshTokenEnc) : null;
    if (!refreshToken) {
      if (await deps.store.renewalRefused(row.userId, leaseId)) ended(row.userId, 'no renewal');
      return null;
    }
    const renewed = await deps.authorization.refresh(app, refreshToken);
    if (renewed.isOk()) {
      await deps.store.renewed(row.userId, leaseId, renewed.value);
      return renewed.value.accessToken;
    }
    if (renewed.error.kind === 'refused') {
      if (await deps.store.renewalRefused(row.userId, leaseId)) {
        ended(row.userId, 'GitHub refused to renew it');
      }
      return null;
    }
    log.warn('Could not renew a GitHub connection; it is tried again on the next use', {
      namespace: 'github-app',
      userId: row.userId,
      error: renewed.error.message,
    });
    await deps.store.releaseLease(row.userId, leaseId);
    return tokenOf(row);
  }

  return {
    /**
     * The user's access token through the connected App, renewed when it is
     * about to expire; null without an active connection, or when it expired
     * and GitHub cannot be asked now. Concurrent callers, in any process, share
     * one renewal: the wait ends with its result or when its lease lapses.
     */
    async accessToken(userId: string): Promise<string | null> {
      const app = await deps.app();
      if (!app) return null;
      for (let waited = false; ; waited = true) {
        const row = usableRow(await deps.store.get(userId), app);
        if (!row) return null;
        // The process this one waited for gave up: asking again at once would not help.
        const gaveUp = waited && !row.leaseId;
        if (gaveUp || msLeft(row) > RENEW_BEFORE_MS) return tokenOf(row);
        const leaseId = nanoid();
        if (await deps.store.takeLease(userId, row.accessTokenHash, leaseId)) {
          return renew(app, row, leaseId);
        }
        await wait(WAIT_MS);
      }
    },

    /** GitHub answered 401 to this token: the user's connection ended there. */
    async tokenRefused(accessToken: string): Promise<void> {
      for (const userId of await deps.store.tokenRefused(accessToken)) {
        ended(userId, 'GitHub refused its token');
      }
    },

    /** GitHub's `github_app_authorization` webhook: the account revoked the App. */
    async revokedOnGithub(appId: string, githubUserId: string): Promise<void> {
      for (const userId of await deps.store.revokedOnGithub(appId, githubUserId)) {
        ended(userId, 'revoked on GitHub');
      }
    },
  };
}

/** The deployment's App when users can connect through it, else null. */
async function connectableApp(): Promise<ConnectableGithubApp | null> {
  const app = await loadGithubAppConfig(process.env, sqlSettingsStore);
  return app.isOk() && app.value && canConnectUsers(app.value) ? app.value : null;
}

/** Production: the database, GitHub and the deployment's App. */
export const connectionStore = createConnectionStore();
export const userConnections = createUserConnections({
  store: connectionStore,
  authorization: createUserAuthorization(),
  app: connectableApp,
});
