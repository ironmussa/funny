/**
 * A user's own connection to GitHub, for the `githubConnection` tRPC router
 * (openspec github-app-one-click-connect). Built per request: GitHub returns
 * the user to the request's origin, and the project's repository is read
 * through the request's runner ports.
 */

import { failure, type ApiFailure, type GithubConnectionPort } from '@funny/api';
import { createGithubFetch } from '@funny/core/github-app';
import { errAsync } from 'neverthrow';

import { accessCapToken } from '../../services/github-app/access-cap-token.js';
import { loadGithubAppConfig, sqlSettingsStore } from '../../services/github-app/app-config.js';
import { createAppReach } from '../../services/github-app/app-reach.js';
import {
  createGithubConnect,
  type ConnectError,
  type GithubConnect,
} from '../../services/github-app/connect.js';
import { createProjectRepo } from '../../services/github-app/project-repo.js';
import { createGithubAppTokenIssuer } from '../../services/github-app/token-issuer.js';
import { githubTrips } from '../../services/github-app/trips.js';
import { createUserAuthorization } from '../../services/github-app/user-authorization.js';
import { connectionStore, userConnections } from '../../services/github-app/user-connection.js';
import type { RunnerPorts } from '../../services/runner-thread-launcher.js';
import { originOf } from './github-app.js';

const STATUS = { refused: 400, 'not-configured': 409, unavailable: 502 } as const;

const connectFailure = (error: ConnectError): ApiFailure =>
  failure(STATUS[error.kind], error.message, error.message);

const noOrigin = () => errAsync(failure(400, 'Missing or invalid Origin'));

const loadApp = () => loadGithubAppConfig(process.env, sqlSettingsStore);

const github = createGithubFetch({ userAgent: 'funny' });
/** One for the process: it remembers installations and the tokens it minted. */
const issuer = createGithubAppTokenIssuer({
  app: loadApp,
  connectionRefused: (token) => userConnections.tokenRefused(token),
});

/** Production: the deployment's App, GitHub, and the caller's runner for the repository. */
export const defaultGithubConnect = (ports: Partial<RunnerPorts>): GithubConnect =>
  createGithubConnect({
    store: connectionStore,
    trips: githubTrips,
    authorization: createUserAuthorization(),
    app: async () => (await loadApp()).unwrapOr(null),
    reach: createAppReach(github),
    github,
    projectRepo: createProjectRepo(ports),
    capToken: accessCapToken,
    issue: issuer.issue,
  });

export function createGithubConnectionPort(
  connect: GithubConnect,
  originHeader: string | undefined,
): GithubConnectionPort {
  const origin = originOf(originHeader);
  return {
    async status(user, projectId) {
      return connect.status(user, projectId).mapErr(connectFailure);
    },
    async start(userId, { projectId, returnTo }) {
      if (!origin) return noOrigin();
      return connect
        .start(userId, origin, { projectId: projectId ?? null, returnTo })
        .map((url) => ({ url }))
        .mapErr(connectFailure);
    },
    async complete(userId, back) {
      if (!origin) return noOrigin();
      return connect.complete(userId, origin, back).mapErr(connectFailure);
    },
    async disconnect(userId) {
      return connect
        .disconnect(userId)
        .map(() => ({ ok: true as const }))
        .mapErr(connectFailure);
    },
  };
}
