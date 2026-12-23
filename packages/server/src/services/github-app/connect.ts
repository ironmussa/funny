/**
 * @domain subdomain: Runner Infrastructure
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * Connecting a user to GitHub through the deployment's App (openspec
 * github-app-one-click-connect): what is missing for them, the trip to GitHub
 * that does it, and the return.
 *
 * A return is worth nothing by itself. GitHub's `code` after an installation
 * was not asked for with a PKCE verifier, and an installation ID can be forged,
 * so an installation only leads to an authorization this server starts, which
 * GitHub answers at once for a user who just gave it. That one is completed
 * only in the session of the user who started it, once, within ten minutes.
 */

import type { GithubFetch } from '@funny/core/github-app';
import type {
  CompleteGithubConnectionBody,
  GithubConnectionComplete,
  GithubConnectionStatus,
  GithubConnectionStep,
} from '@funny/shared/contracts/github-connection';
import { errorMessage } from '@funny/shared/errors';
import { err, ok, ResultAsync, type Result } from 'neverthrow';
import { z } from 'zod';

import { audit } from '../../lib/audit.js';
import { log } from '../../lib/logger.js';
import { canConnectUsers, type ConnectableGithubApp, type GithubAppConfig } from './app-config.js';
import type { AppReach, AppReachReader } from './app-reach.js';
import type { ConnectionRow, ConnectionState, ConnectionStore } from './connections.js';
import type { ProjectRepo } from './project-repo.js';
import type { IssueError, RepoToken } from './token-issuer.js';
import { CONNECT_CALLBACK_PATH, returnPath, type Trip, type Trips } from './trips.js';
import { authorizeUrl, newPkceVerifier, type UserAuthorization } from './user-authorization.js';

export interface ConnectError {
  /** `refused`: this return or request is not valid; `unavailable`: try again later. */
  kind: 'refused' | 'not-configured' | 'unavailable';
  message: string;
}

export interface GithubConnectDeps {
  store: ConnectionStore;
  trips: Trips;
  authorization: Pick<UserAuthorization, 'exchange'>;
  /** The connected App, whether or not users can connect through it. */
  app: () => Promise<GithubAppConfig | null>;
  reach: AppReachReader;
  github: GithubFetch;
  projectRepo: ProjectRepo;
  /** The token that caps the user's access to a project's repository (`accessCapToken`). */
  capToken: (userId: string, projectId: string | null) => Promise<string | null>;
  issue: (repo: string, capToken: string | null) => ResultAsync<RepoToken, IssueError>;
}

const unavailable = (cause: unknown): ConnectError => {
  log.warn('A step of connecting GitHub failed', {
    namespace: 'github-app',
    error: errorMessage(cause),
  });
  return { kind: 'unavailable', message: 'GitHub could not be asked. Try again.' };
};

const userSchema = z.object({ id: z.number().int(), login: z.string().min(1) });
const installationsSchema = z.object({ total_count: z.number() });

/** Where to go to give the App the repository, as far as GitHub says. */
function repositoryLinks(reach: AppReach): Partial<GithubConnectionStatus> {
  if (reach.kind === 'installed') return { manageUrl: reach.manageUrl };
  if (reach.kind === 'private') return { makePublicUrl: reach.makePublicUrl };
  return {};
}

/** What the App lacks for users to connect, as the user can act on it. */
function appStep(app: GithubAppConfig | null, isAdmin: boolean) {
  if (!isAdmin) return 'ask-admin' as const;
  return app ? ('add-client-secret' as const) : ('create-app' as const);
}

function connectionView(row: ConnectionRow | null) {
  if (!row) return { login: null, connection: null };
  // SAFETY: only connections.ts writes `state`, and only a ConnectionState.
  return { login: row.login, connection: row.state as ConnectionState };
}

const UNKNOWN_RETURN = 'This return from GitHub was not started here, was used, or expired';

function refuse(
  userId: string,
  message: string,
  startedBy: string | null,
): Result<never, ConnectError> {
  audit({
    action: 'github.connection_refused',
    actorId: userId,
    detail: message,
    meta: { startedBy },
  });
  return err({ kind: 'refused', message: `${message}. Start again from funny.` });
}

/** What is known when asking about a project's repository. */
interface RepositoryAsk {
  userId: string;
  projectId: string | null;
  app: GithubAppConfig;
  repo: string;
  known: Omit<GithubConnectionStatus, 'step'>;
  connected: boolean;
  /** The step that connects this user. */
  toConnect: GithubConnectionStep;
}

export function createGithubConnect(deps: GithubConnectDeps) {
  const accountOf = (repo: string) => repo.split('/')[0] ?? '';

  async function readAs<T>(accessToken: string, path: string, schema: z.ZodType<T>): Promise<T> {
    const res = await deps.github(path, { auth: `Bearer ${accessToken}` });
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path}`);
    return schema.parse(await res.json());
  }

  async function authorizeTrip(
    app: ConnectableGithubApp,
    trip: Omit<Trip, 'kind' | 'verifier'>,
  ): Promise<string> {
    const verifier = newPkceVerifier();
    const state = await deps.trips.begin({ ...trip, kind: 'authorize', verifier });
    const redirectUri = `${trip.origin}${CONNECT_CALLBACK_PATH}`;
    return authorizeUrl(app.clientId, { state, verifier, redirectUri });
  }

  async function installTrip(url: string, trip: Omit<Trip, 'kind' | 'verifier'>): Promise<string> {
    const state = await deps.trips.begin({ ...trip, kind: 'install', installed: true });
    return `${url}?state=${state}`;
  }

  /** The connection as far as it goes through the App connected now. */
  async function currentConnection(
    userId: string,
    app: GithubAppConfig,
  ): Promise<ConnectionRow | null> {
    const row = await deps.store.get(userId);
    return row?.appId === app.appId ? row : null;
  }

  async function status(
    userId: string,
    isAdmin: boolean,
    projectId: string | null,
  ): Promise<Result<GithubConnectionStatus, ConnectError>> {
    const [app, repo] = await Promise.all([
      deps.app(),
      projectId ? deps.projectRepo(userId, projectId) : null,
    ]);
    if (!app) return ok({ ...connectionView(null), repo, step: appStep(null, isAdmin) });
    const row = await currentConnection(userId, app);
    const known = { ...connectionView(row), repo };
    const connected = row?.state === 'active';
    const toConnect = canConnectUsers(app) ? ('authorize' as const) : appStep(app, isAdmin);
    if (!repo) return ok({ ...known, step: connected ? 'ready' : toConnect });
    return repositoryStatus({ userId, projectId, app, repo, known, connected, toConnect });
  }

  /** The step for a project's repository: whether a token for it can be issued, and if not why. */
  async function repositoryStatus(
    ask: RepositoryAsk,
  ): Promise<Result<GithubConnectionStatus, ConnectError>> {
    const { userId, app, repo, known, connected, toConnect } = ask;
    const token = await deps.capToken(userId, ask.projectId);
    if (!token) return ok({ ...known, step: toConnect });
    const issued = await deps.issue(repo, token);
    if (issued.isOk()) {
      await deps.store.installSettled(userId, repo);
      return ok({ ...known, step: 'ready' });
    }
    // The answer may have ended the connection (GitHub refused its token).
    const after = await currentConnection(userId, app);
    if (connected && after?.state !== 'active') {
      return ok({ ...known, connection: 'revoked', step: toConnect });
    }
    return withoutToken(ask, issued.error);
  }

  /** The step when no token for the repository can be issued. */
  async function withoutToken(
    { userId, app, repo, known, connected, toConnect }: RepositoryAsk,
    error: IssueError,
  ): Promise<Result<GithubConnectionStatus, ConnectError>> {
    switch (error.kind) {
      case 'not-reachable':
      case 'not-installed': {
        if (await deps.store.installPending(userId, repo)) {
          return ok({ ...known, step: 'waiting-approval' });
        }
        const links = repositoryLinks(await deps.reach.of(app, accountOf(repo)));
        return ok({ ...known, ...links, step: 'choose-repositories' });
      }
      case 'no-access':
        // A saved token without access: the user's own connection may have it.
        return ok({ ...known, step: connected ? 'choose-repositories' : toConnect });
      default:
        return err({ kind: 'unavailable', message: error.message });
    }
  }

  async function start(
    userId: string,
    origin: string,
    input: { projectId: string | null; returnTo?: string },
  ): Promise<Result<string, ConnectError>> {
    const app = await deps.app();
    if (!app || !canConnectUsers(app)) {
      return err({
        kind: 'not-configured',
        message: 'Users cannot connect through the GitHub App of this server yet',
      });
    }
    const { projectId } = input;
    const trip = { userId, origin, projectId, returnTo: returnPath(input.returnTo) };
    const [row, repo] = await Promise.all([
      currentConnection(userId, app),
      projectId ? deps.projectRepo(userId, projectId) : null,
    ]);
    const url = await installPage(app, trip, repo, row?.state === 'active');
    return ok(url ?? (await authorizeTrip(app, trip)));
  }

  /** The page that gives the App the repository, when that comes before authorizing. */
  async function installPage(
    app: ConnectableGithubApp,
    trip: Omit<Trip, 'kind' | 'verifier'>,
    repo: string | null,
    connected: boolean,
  ): Promise<string | null> {
    if (!repo) return connected ? installTrip(await deps.reach.installUrl(app), trip) : null;
    await deps.store.installSettled(trip.userId, repo);
    const reach = await deps.reach.of(app, accountOf(repo));
    // Installing also authorizes, so it goes first: one page on GitHub for both.
    if (reach.kind === 'installable') return installTrip(reach.installUrl, trip);
    return reach.kind === 'installed' && connected ? reach.manageUrl : null;
  }

  /** The App is not installed anywhere the user can use it: that is the next page. */
  async function installAfterwards(
    app: ConnectableGithubApp,
    trip: Trip,
    accessToken: string,
  ): Promise<string | null> {
    // Sent there once already: whatever the user chose, the trip ends.
    if (trip.installed || trip.projectId) return null;
    const { total_count: installations } = await readAs(
      accessToken,
      '/user/installations?per_page=1',
      installationsSchema,
    );
    return installations > 0 ? null : installTrip(await deps.reach.installUrl(app), trip);
  }

  async function authorized(
    app: ConnectableGithubApp,
    trip: Trip,
    code: string,
  ): Promise<Result<GithubConnectionComplete, ConnectError>> {
    const tokens = await deps.authorization.exchange(app, {
      code,
      verifier: trip.verifier ?? '',
      redirectUri: `${trip.origin}${CONNECT_CALLBACK_PATH}`,
    });
    if (tokens.isErr()) return err({ ...tokens.error });
    const { accessToken } = tokens.value;
    const user = await readAs(accessToken, '/user', userSchema);
    await deps.store.connect(
      trip.userId,
      app.appId,
      { githubUserId: String(user.id), login: user.login },
      tokens.value,
    );
    audit({
      action: 'github.connected',
      actorId: trip.userId,
      detail: `GitHub account ${user.login} connected`,
      meta: { appId: app.appId, githubUserId: String(user.id) },
    });
    // Connected already: a failure here is logged, and what is missing shows as the next step.
    const url = await ResultAsync.fromPromise(
      installAfterwards(app, trip, accessToken),
      unavailable,
    ).unwrapOr(null);
    return ok(url ? { next: 'github', url } : { next: 'done', returnTo: trip.returnTo });
  }

  /** Back from GitHub's installation page, with or without the trip it was started on. */
  async function installed(
    app: ConnectableGithubApp,
    trip: Omit<Trip, 'kind' | 'verifier'>,
    setupAction: string | undefined,
  ): Promise<GithubConnectionComplete> {
    if (setupAction === 'request') {
      const repo = trip.projectId ? await deps.projectRepo(trip.userId, trip.projectId) : null;
      if (repo) await deps.store.installRequested(trip.userId, repo);
      const row = await currentConnection(trip.userId, app);
      if (row?.state === 'active') return { next: 'done', returnTo: trip.returnTo };
    }
    return { next: 'github', url: await authorizeTrip(app, trip) };
  }

  async function completeTrip(
    app: ConnectableGithubApp,
    trip: Trip,
    userId: string,
    back: CompleteGithubConnectionBody,
  ): Promise<Result<GithubConnectionComplete, ConnectError>> {
    if (trip.userId !== userId) {
      return refuse(userId, 'This return from GitHub belongs to another user', trip.userId);
    }
    if (trip.kind === 'create-app') return refuse(userId, UNKNOWN_RETURN, null);
    if (trip.kind === 'install') return ok(await installed(app, trip, back.setupAction));
    if (back.code) return authorized(app, trip, back.code);
    // The user pressed Cancel: nothing changed, back to where they were.
    return ok({ next: 'done', returnTo: trip.returnTo });
  }

  async function complete(
    userId: string,
    origin: string,
    back: CompleteGithubConnectionBody,
  ): Promise<Result<GithubConnectionComplete, ConnectError>> {
    const app = await deps.app();
    if (!app || !canConnectUsers(app)) {
      return err({ kind: 'not-configured', message: 'The GitHub App is not connected' });
    }
    const trip = await deps.trips.finish(back.state);
    if (trip) return completeTrip(app, trip, userId, back);
    if (back.state || !back.setupAction) return refuse(userId, UNKNOWN_RETURN, null);
    // Installed from GitHub's own pages: no trip of ours, so nothing in it is
    // trusted, and this user starts an authorization of their own.
    const own = { userId, origin, projectId: null, returnTo: returnPath(undefined) };
    return ok(await installed(app, { ...own, installed: true }, back.setupAction));
  }

  /** Run a step whose reads reject when GitHub or the database cannot be asked. */
  const run = <T>(step: () => Promise<Result<T, ConnectError>>): ResultAsync<T, ConnectError> =>
    ResultAsync.fromPromise(step(), unavailable).andThen((result) => result);

  return {
    /** The user's one next step, for a project's repository or for the account alone. */
    status: (user: { id: string; isAdmin: boolean }, projectId: string | null) =>
      run(() => status(user.id, user.isAdmin, projectId)),
    /** The page on GitHub that does the next step. */
    start: (
      userId: string,
      origin: string,
      input: { projectId: string | null; returnTo?: string },
    ) => run(() => start(userId, origin, input)),
    /** The browser is back from GitHub, in this user's session. */
    complete: (userId: string, origin: string, back: CompleteGithubConnectionBody) =>
      run(() => complete(userId, origin, back)),
    /** Forget the user's connection. */
    disconnect: (userId: string) =>
      run(async () => {
        if (await deps.store.remove(userId)) {
          audit({
            action: 'github.disconnected',
            actorId: userId,
            detail: 'GitHub account disconnected',
          });
        }
        return ok(undefined);
      }),
  };
}

export type GithubConnect = ReturnType<typeof createGithubConnect>;
