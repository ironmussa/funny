/**
 * GitHub App installation tokens (sandbox-github-app-tokens), shared by the
 * funny server and the issue factory.
 *
 * A token is restricted by GitHub to ONE repository and to the permission set
 * the caller asks for, and lives an hour. Who may ask for what is the caller's
 * decision: the server caps a sandbox token by the thread owner's own access;
 * the issue factory, whose App is installed only on the repositories it
 * watches, uses the App's write set. The App's key is never part of a result.
 */

import { GITHUB_APP_TOKEN_REUSE_MARGIN_MS } from '@funny/shared/github-app-token';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import {
  createGithubGateway,
  githubGateway,
  type GithubGateway,
  type ReadPolicy,
} from '../github-api/index.js';
import { signAppJwt } from './app-jwt.js';

export type GithubPermissionLevel = 'read' | 'write';
/** GitHub App permissions, e.g. `{ contents: 'write', metadata: 'read' }`. */
export type GithubPermissions = Record<string, GithubPermissionLevel>;

export interface GithubAppCredentials {
  appId: string;
  privateKey: string;
  /** The App's slug, when known: a "not installed" error then links to its install page. */
  slug?: string | null;
}

/** GitHub's page to install the App on an account and pick its repositories. */
export function githubAppInstallUrl(slug: string): string {
  return `https://github.com/apps/${encodeURIComponent(slug)}/installations/new`;
}

export type GithubAppErrorKind = 'not-configured' | 'not-installed' | 'github-error';
export interface GithubAppError {
  kind: GithubAppErrorKind;
  message: string;
}

export interface InstallationToken {
  token: string;
  expiresAt: string;
  /** `owner/name`, lowercase. */
  repo: string;
}

export interface GithubRestOptions {
  /** A `fetch` of the caller's own (tests): the calls then go through a gateway of their own. */
  fetch?: typeof fetch;
  /** API root, `https://api.github.com` by default. */
  api?: string;
  userAgent?: string;
  /** The gateway the calls go through; the process's by default. */
  gateway?: GithubGateway;
}

export type GithubRest = (
  path: string,
  init: {
    method: string;
    /** The full `Authorization` value; `null` asks without one. */
    auth: string | null;
    body?: string;
    timeoutMs?: number;
    /** How a GET uses the kept answers; GitHub is asked every time by default. */
    read?: ReadPolicy;
    /** A POST that only reads (a GraphQL query): it waits out a rate limit like a GET. */
    reads?: boolean;
  },
) => ResultAsync<Response, GithubAppError>;

const DEFAULT_API = 'https://api.github.com';

/** One gateway per injected `fetch` and API root, so its callers share what it keeps. */
const injectedGateways = new WeakMap<typeof fetch, Map<string, GithubGateway>>();

/**
 * The gateway a caller's options name: the one given; else the process's,
 * unless the caller brought a `fetch` of its own or another API root (tests,
 * GitHub Enterprise), which get one gateway per `fetch` and root. A caller
 * that passes the global `fetch` and GitHub's own root still shares the
 * process's: what is kept and a credential's cooldown must not depend on how
 * a caller spelled the defaults.
 */
export function githubGatewayFor(options: GithubRestOptions): GithubGateway {
  if (options.gateway) return options.gateway;
  const api = options.api ?? DEFAULT_API;
  const ownFetch = options.fetch && options.fetch !== globalThis.fetch ? options.fetch : undefined;
  if (!ownFetch && api === DEFAULT_API) return githubGateway;
  if (!ownFetch) return createGithubGateway({ api });
  let byApi = injectedGateways.get(ownFetch);
  if (!byApi) {
    byApi = new Map();
    injectedGateways.set(ownFetch, byApi);
  }
  let gateway = byApi.get(api);
  if (!gateway) {
    gateway = createGithubGateway({ fetch: ownFetch, api });
    byApi.set(api, gateway);
  }
  return gateway;
}

/**
 * A GitHub REST caller through the gateway (`@funny/core/github-api`): a GET
 * is confirmed with its ETag, and a rate-limited credential is not asked
 * again before its time. No answer at all is a `github-error`.
 */
export function createGithubRest(options: GithubRestOptions = {}): GithubRest {
  const gateway = githubGatewayFor(options);
  const userAgent = options.userAgent ?? 'funny-github-app';
  return (path, init) =>
    gateway
      .request({
        method: init.method,
        path,
        authorization: init.auth,
        body: init.body,
        headers: { 'user-agent': userAgent },
        timeoutMs: init.timeoutMs,
        read: init.read,
        reads: init.reads,
      })
      .mapErr((error) => githubAppError('github-error', error.message));
}

/** A GitHub call that answers a `Response`, and rejects when GitHub gave no answer. */
export type GithubFetch = (
  path: string,
  init?: { method?: string; auth?: string | null },
) => Promise<Response>;

/** {@link createGithubRest} for a caller that handles a failure with `try` / `catch`. */
export function createGithubFetch(options: GithubRestOptions = {}): GithubFetch {
  const rest = createGithubRest(options);
  return async (path, init) => {
    const result = await rest(path, { method: init?.method ?? 'GET', auth: init?.auth ?? null });
    if (result.isErr()) throw new Error(result.error.message);
    return result.value;
  };
}

export interface InstallationTokenIssuerOptions extends GithubRestOptions {
  now?: () => Date;
}

export interface InstallationTokenRequest {
  app: GithubAppCredentials;
  /** `owner/name`; compared case-insensitively. */
  repo: string;
  permissions: GithubPermissions;
}

export interface InstallationTokenIssuer {
  /**
   * A token for `repo` with `permissions`, reused while it has more than
   * `GITHUB_APP_TOKEN_REUSE_MARGIN_MS` left.
   */
  issue(request: InstallationTokenRequest): ResultAsync<InstallationToken, GithubAppError>;
}

/**
 * How long a FOUND installation is remembered (its id does not change). A
 * missing one is not remembered: installing the App is what a member does right
 * after seeing that error, and the next attempt must see it.
 */
const INSTALLATION_CACHE_MS = 10 * 60 * 1000;

export const githubAppError = (kind: GithubAppErrorKind, message: string): GithubAppError => ({
  kind,
  message,
});

/** GitHub's installation response carries a numeric id; anything else is unusable. */
/** GitHub's `GET /repos/{repo}/installation`, the fields read here. */
interface InstallationBody {
  id?: number;
  account?: { login?: string } | null;
}

/**
 * Whether the installation belongs to another account than the repository
 * asked for: GitHub redirects the old name of a transferred repository, and a
 * token minted there for the old bare name could open a repository of the new
 * account that happens to have it.
 */
function isOfAnotherAccount(body: InstallationBody, repo: string): boolean {
  const login = body.account?.login?.toLowerCase();
  return login !== undefined && login !== repo.split('/')[0];
}

function hasInstallationId(body: { id?: unknown }): body is { id: number } {
  return typeof body.id === 'number';
}

const permissionsKey = (permissions: GithubPermissions) =>
  Object.keys(permissions)
    .sort()
    .map((name) => `${name}=${permissions[name]}`)
    .join(',');

export function createInstallationTokenIssuer(
  options: InstallationTokenIssuerOptions = {},
): InstallationTokenIssuer {
  const github = createGithubRest(options);
  const now = options.now ?? (() => new Date());
  const installations = new Map<string, { id: number; until: number }>();
  const tokens = new Map<string, InstallationToken>();
  /** Tokens being minted: calls that ask together wait for one mint. */
  const minting = new Map<string, ResultAsync<InstallationToken, GithubAppError>>();

  const notInstalled = (repo: string, slug?: string | null) =>
    githubAppError(
      'not-installed',
      slug
        ? `The GitHub App is not installed on ${repo}. Install it on that repository: ${githubAppInstallUrl(slug)}`
        : `The GitHub App is not installed on ${repo}`,
    );

  const movedAway = (repo: string) =>
    githubAppError(
      'not-installed',
      `${repo} was renamed or moved to another account on GitHub. Point the checkout's remote at its present address (git remote set-url origin <url>).`,
    );

  function installationId(
    app: GithubAppCredentials,
    repo: string,
    jwt: string,
  ): ResultAsync<number, GithubAppError> {
    const key = `${app.appId}:${repo}`;
    const cached = installations.get(key);
    if (cached && cached.until > now().getTime()) return okAsync(cached.id);
    return github(`/repos/${repo}/installation`, { method: 'GET', auth: `Bearer ${jwt}` }).andThen(
      (res): ResultAsync<number, GithubAppError> => {
        if (res.status === 404) return errAsync(notInstalled(repo, app.slug));
        if (!res.ok) {
          return errAsync(
            githubAppError('github-error', `GitHub answered ${res.status} for the installation`),
          );
        }
        // SAFETY: unchecked GitHub body typed as optional fields only; `id` is
        // checked to be a number below before it is used or cached.
        return ResultAsync.fromPromise(res.json() as Promise<InstallationBody>, () =>
          githubAppError('github-error', 'unreadable installation response'),
        ).andThen((body) => {
          if (!hasInstallationId(body)) {
            return errAsync(githubAppError('github-error', 'installation without id'));
          }
          if (isOfAnotherAccount(body, repo)) return errAsync(movedAway(repo));
          installations.set(key, { id: body.id, until: now().getTime() + INSTALLATION_CACHE_MS });
          return okAsync(body.id);
        });
      },
    );
  }

  function mint(
    repo: string,
    permissions: GithubPermissions,
    jwt: string,
    id: number,
  ): ResultAsync<InstallationToken, GithubAppError> {
    const name = repo.split('/')[1];
    return github(`/app/installations/${id}/access_tokens`, {
      method: 'POST',
      auth: `Bearer ${jwt}`,
      body: JSON.stringify({ repositories: [name], permissions }),
    }).andThen((res): ResultAsync<InstallationToken, GithubAppError> => {
      if (!res.ok) {
        return errAsync(githubAppError('github-error', `GitHub refused the token (${res.status})`));
      }
      // SAFETY: unchecked GitHub body typed as optional fields only; the token
      // and expiry are checked to be present (truthy) below before they are
      // used, a body without them is refused.
      return ResultAsync.fromPromise(
        res.json() as Promise<{ token?: string; expires_at?: string }>,
        () => githubAppError('github-error', 'unreadable token response'),
      ).andThen((body) =>
        body.token && body.expires_at
          ? okAsync({ token: body.token, expiresAt: body.expires_at, repo })
          : errAsync(githubAppError('github-error', 'token response without token')),
      );
    });
  }

  return {
    issue({ app, repo, permissions }) {
      const normalized = repo.toLowerCase();
      const cacheKey = `${app.appId}:${normalized}:${permissionsKey(permissions)}`;
      const cached = tokens.get(cacheKey);
      if (
        cached &&
        Date.parse(cached.expiresAt) - now().getTime() > GITHUB_APP_TOKEN_REUSE_MARGIN_MS
      ) {
        return okAsync(cached);
      }
      const running = minting.get(cacheKey);
      if (running) return running;
      const jwt = signAppJwt(app.appId, app.privateKey, now());
      if (jwt.isErr()) return errAsync(githubAppError('not-configured', jwt.error));
      const minted = installationId(app, normalized, jwt.value)
        .andThen((id) => mint(normalized, permissions, jwt.value, id))
        .map((token) => {
          tokens.set(cacheKey, token);
          return token;
        });
      minting.set(cacheKey, minted);
      const clear = () => minting.delete(cacheKey);
      void minted.then(clear, clear);
      return minted;
    },
  };
}
