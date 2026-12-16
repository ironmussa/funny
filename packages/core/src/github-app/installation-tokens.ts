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
  fetch?: typeof fetch;
  /** API root, `https://api.github.com` by default. */
  api?: string;
  userAgent?: string;
}

export type GithubRest = (
  path: string,
  init: { method: string; auth: string; body?: string; ifNoneMatch?: string },
) => ResultAsync<Response, GithubAppError>;

/** A GitHub REST caller with GitHub's headers; a network failure is a `github-error`. */
export function createGithubRest(options: GithubRestOptions = {}): GithubRest {
  const doFetch = options.fetch ?? fetch;
  const api = options.api ?? 'https://api.github.com';
  const userAgent = options.userAgent ?? 'funny-github-app';
  return (path, init) =>
    ResultAsync.fromPromise(
      doFetch(`${api}${path}`, {
        method: init.method,
        body: init.body,
        headers: Object.assign(
          {
            accept: 'application/vnd.github+json',
            'x-github-api-version': '2022-11-28',
            'user-agent': userAgent,
            authorization: init.auth,
          },
          init.body ? { 'content-type': 'application/json' } : undefined,
          init.ifNoneMatch ? { 'if-none-match': init.ifNoneMatch } : undefined,
        ),
      }),
      (error) => githubAppError('github-error', `GitHub unreachable: ${String(error)}`),
    );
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

  const notInstalled = (repo: string, slug?: string | null) =>
    githubAppError(
      'not-installed',
      slug
        ? `The GitHub App is not installed on ${repo}. Install it on that repository: ${githubAppInstallUrl(slug)}`
        : `The GitHub App is not installed on ${repo}`,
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
        return ResultAsync.fromPromise(res.json() as Promise<{ id?: number }>, () =>
          githubAppError('github-error', 'unreadable installation response'),
        ).andThen((body) => {
          if (!hasInstallationId(body)) {
            return errAsync(githubAppError('github-error', 'installation without id'));
          }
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
      const jwt = signAppJwt(app.appId, app.privateKey, now());
      if (jwt.isErr()) return errAsync(githubAppError('not-configured', jwt.error));
      return installationId(app, normalized, jwt.value)
        .andThen((id) => mint(normalized, permissions, jwt.value, id))
        .map((token) => {
          tokens.set(cacheKey, token);
          return token;
        });
    },
  };
}
