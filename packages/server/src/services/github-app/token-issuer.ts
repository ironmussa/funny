/**
 * @domain subdomain: Runner Infrastructure
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 *
 * GitHub tokens for sandbox threads (sandbox-github-app-tokens).
 *
 * A sandbox gets a GitHub App installation token restricted by GitHub to one
 * repository, valid for an hour. Its permissions are capped by the thread
 * owner's own access to that repository, checked with the owner's GitHub
 * connection or PAT here on the server: an installation covers a whole account, so without this check
 * any funny user could point a project at a repository the App can reach and
 * get a write token for it. Neither the App's key nor the owner's PAT is ever
 * part of the result. Minting itself (the App JWT, the installation, the
 * repository-scoped token and its reuse) is `@funny/core/github-app`; the cap
 * stays here, on the server.
 */

import { createHash } from 'node:crypto';

import {
  createGithubRest,
  createInstallationTokenIssuer,
  type GithubAppErrorKind,
  type GithubPermissions,
} from '@funny/core/github-app';
import { err, errAsync, ok, okAsync, ResultAsync, type Result } from 'neverthrow';

import type { GithubAppConfig } from './app-config.js';

export type AccessLevel = 'write' | 'read';

/** What a sandbox token may do, per the owner's level. A subset of the App's permissions. */
export const SANDBOX_PERMISSIONS: Record<AccessLevel, GithubPermissions> = {
  write: {
    contents: 'write',
    pull_requests: 'write',
    issues: 'write',
    workflows: 'write',
    actions: 'read',
    checks: 'read',
    statuses: 'read',
    metadata: 'read',
  },
  read: {
    contents: 'read',
    pull_requests: 'read',
    issues: 'read',
    actions: 'read',
    checks: 'read',
    statuses: 'read',
    metadata: 'read',
  },
};

/**
 * The only token that may write checks: the server's, to publish the factory's
 * `funny/regression-proof` check (factory-quality-gates). Never given to a
 * sandbox or an agent: anything there could then forge the proof's check.
 */
export const CHECK_PUBLISH_PERMISSIONS: GithubPermissions = { checks: 'write', metadata: 'read' };

/**
 * The only token that may write commit statuses: the server's, to publish the
 * factory's `funny/review` verdict (factory-agent-roles). Never given to a
 * sandbox or an agent: anything there could then forge a passing review.
 */
export const STATUS_PUBLISH_PERMISSIONS: GithubPermissions = {
  statuses: 'write',
  metadata: 'read',
};

/**
 * The only token that may re-run GitHub Actions jobs: the server's, for the
 * factory to re-run the checks a GitHub limit kept from running (Actions
 * budget, artifact storage, billing) once that limit is lifted. Never given to
 * a sandbox or an agent.
 */
export const ACTIONS_RERUN_PERMISSIONS: GithubPermissions = {
  actions: 'write',
  metadata: 'read',
};

/**
 * What the App asks for when it is created: the sandbox set plus what only the
 * server writes (checks, commit statuses, Actions re-runs). Sandbox tokens stay
 * on `SANDBOX_PERMISSIONS`, where all three are read-only.
 */
export const APP_PERMISSIONS: GithubPermissions = {
  ...SANDBOX_PERMISSIONS.write,
  actions: 'write',
  checks: 'write',
  statuses: 'write',
};

/**
 * `not-reachable`: a user's connection cannot see the repository. GitHub
 * answers the same for "the App is not installed there", "no access" and "does
 * not exist", and so does funny, so nobody learns that a private one exists.
 */
export type IssueErrorKind = GithubAppErrorKind | 'no-access' | 'not-reachable';
export interface IssueError {
  kind: IssueErrorKind;
  message: string;
}

export interface RepoToken {
  token: string;
  expiresAt: string;
  /** `owner/name`, lowercase. */
  repo: string;
  level: AccessLevel;
}

export interface TokenIssuerDeps {
  app(): ResultAsync<GithubAppConfig | null, string>;
  /** GitHub answered 401 to a user's connection token: it was revoked there. */
  connectionRefused(token: string): Promise<void>;
  fetch?: typeof fetch;
  api?: string;
  now?: () => Date;
}

/** How long the owner's level on a repository is remembered. */
const CACHE_MS = 10 * 60 * 1000;
/** Owner-level entries at which a read also drops the expired ones. */
const OWNER_LEVELS_SWEEP_AT = 1_000;
const USER_AGENT = 'funny-sandbox-github-app';

const fail = (kind: IssueErrorKind, message: string): IssueError => ({ kind, message });
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** A user's token through a GitHub App (their connection); GitHub names the kind in the prefix. */
const isConnectionToken = (token: string) => token.startsWith('ghu_');

/** Why there is no token for an owner without a level on `repo`. */
const withoutAccess = (repo: string, ownerToken: string): IssueError =>
  isConnectionToken(ownerToken)
    ? fail('not-reachable', `The GitHub App cannot reach ${repo} with your account`)
    : fail('no-access', `The thread owner has no access to ${repo}`);

function levelOf(permissions: Record<string, boolean> | undefined): AccessLevel | null {
  if (!permissions) return null;
  if (permissions.admin || permissions.maintain || permissions.push) return 'write';
  if (permissions.triage || permissions.pull) return 'read';
  return null;
}

export function createGithubAppTokenIssuer(deps: TokenIssuerDeps) {
  const rest = { fetch: deps.fetch, api: deps.api, userAgent: USER_AGENT };
  const github = createGithubRest(rest);
  const now = deps.now ?? (() => new Date());
  const installationTokens = createInstallationTokenIssuer({ ...rest, now });
  const ownerLevels = new Map<string, { level: AccessLevel | null; until: number }>();

  /** The owner's own level on `repo`, read with their token (cached by its hash). */
  function ownerLevel(
    repo: string,
    ownerToken: string,
  ): ResultAsync<AccessLevel | null, IssueError> {
    const key = `${sha256(ownerToken)}:${repo}`;
    const cached = ownerLevels.get(key);
    if (cached && cached.until > now().getTime()) return okAsync(cached.level);
    // An expired entry goes; a full cache drops its other expired ones too.
    if (cached) ownerLevels.delete(key);
    if (ownerLevels.size >= OWNER_LEVELS_SWEEP_AT) {
      const at = now().getTime();
      for (const [other, entry] of ownerLevels) if (entry.until <= at) ownerLevels.delete(other);
    }
    return github(`/repos/${repo}`, { method: 'GET', auth: `Bearer ${ownerToken}` }).andThen(
      (res): ResultAsync<AccessLevel | null, IssueError> => {
        if (res.status === 404 || res.status === 403 || res.status === 401) {
          if (isConnectionToken(ownerToken)) {
            // Not remembered: choosing repositories is what the user does next.
            const told = res.status === 401 ? deps.connectionRefused(ownerToken) : undefined;
            return ResultAsync.fromPromise(Promise.resolve(told), (error) =>
              fail('github-error', String(error)),
            ).map(() => null);
          }
          ownerLevels.set(key, { level: null, until: now().getTime() + CACHE_MS });
          return okAsync(null);
        }
        if (!res.ok)
          return errAsync(fail('github-error', `GitHub answered ${res.status} for ${repo}`));
        return ResultAsync.fromPromise(
          // SAFETY: res.ok held; GitHub's GET /repos/{repo} answers a repository object whose `permissions` maps permission names to booleans.
          res.json() as Promise<{ full_name?: string; permissions?: Record<string, boolean> }>,
          () => fail('github-error', 'unreadable repository response'),
        ).andThen((body) => {
          // GitHub redirects a renamed or transferred repository. The access it
          // reports is to the new one, but a token is minted by the asked name.
          if (body.full_name && body.full_name.toLowerCase() !== repo) {
            return errAsync(
              fail('no-access', `${repo} is now ${body.full_name}: use its new address`),
            );
          }
          const level = levelOf(body.permissions);
          ownerLevels.set(key, { level, until: now().getTime() + CACHE_MS });
          return okAsync(level);
        });
      },
    );
  }

  /** The connected App, or `not-configured`. */
  const connectedApp = () =>
    deps
      .app()
      .mapErr((message) => fail('not-configured', message))
      .andThen((app) =>
        app ? okAsync(app) : errAsync(fail('not-configured', 'No GitHub App is connected')),
      );

  /** A token for `repo` with what `permissionsFor` gives the owner's level on it. */
  function issueCapped(
    repo: string,
    ownerToken: string,
    permissionsFor: (level: AccessLevel) => Result<GithubPermissions, IssueError>,
  ): ResultAsync<RepoToken, IssueError> {
    return connectedApp().andThen((app) =>
      ownerLevel(repo, ownerToken).andThen((level) => {
        if (!level) return errAsync(withoutAccess(repo, ownerToken));
        return permissionsFor(level)
          .asyncAndThen((permissions) => installationTokens.issue({ app, repo, permissions }))
          .map((token): RepoToken => ({ ...token, level }));
      }),
    );
  }

  /**
   * A token with `permissions` for the server's own use on `repo`: only for
   * an owner with write access. `what` names the action in the refusal.
   */
  function issueServerOnly(
    repo: string,
    ownerToken: string | null,
    permissions: GithubPermissions,
    what: string,
  ): ResultAsync<RepoToken, IssueError> {
    const normalized = repo.toLowerCase();
    if (!ownerToken) {
      return errAsync(fail('no-access', 'The owner has no GitHub token to check access with'));
    }
    return issueCapped(normalized, ownerToken, (level) =>
      level === 'write'
        ? ok(permissions)
        : err(fail('no-access', `${what} on ${normalized} needs write access`)),
    );
  }

  return {
    /**
     * A token for `repo` (`owner/name`) capped by the owner's access, reused
     * while it has more than ten minutes left.
     */
    issue(repo: string, ownerToken: string | null): ResultAsync<RepoToken, IssueError> {
      const normalized = repo.toLowerCase();
      if (!ownerToken) {
        return errAsync(
          fail('no-access', 'The thread owner has no GitHub token to check access with'),
        );
      }
      return issueCapped(normalized, ownerToken, (level) => ok(SANDBOX_PERMISSIONS[level]));
    },

    /**
     * A token that can only write checks on `repo` (`CHECK_PUBLISH_PERMISSIONS`),
     * for the server's own use: only for an owner with write access. Fails while
     * the installation has not accepted `checks: write`.
     */
    issueCheckPublisher(
      repo: string,
      ownerToken: string | null,
    ): ResultAsync<RepoToken, IssueError> {
      return issueServerOnly(repo, ownerToken, CHECK_PUBLISH_PERMISSIONS, 'Publishing a check');
    },

    /**
     * A token that can only write commit statuses on `repo`
     * (`STATUS_PUBLISH_PERMISSIONS`), under the same rules. Fails while the
     * installation has not accepted `statuses: write`.
     */
    issueStatusPublisher(
      repo: string,
      ownerToken: string | null,
    ): ResultAsync<RepoToken, IssueError> {
      return issueServerOnly(repo, ownerToken, STATUS_PUBLISH_PERMISSIONS, 'Publishing a status');
    },

    /**
     * A token that can only re-run Actions jobs on `repo`
     * (`ACTIONS_RERUN_PERMISSIONS`), under the same rules. Fails while the
     * installation has not accepted `actions: write`.
     */
    issueActionsRerunner(
      repo: string,
      ownerToken: string | null,
    ): ResultAsync<RepoToken, IssueError> {
      return issueServerOnly(repo, ownerToken, ACTIONS_RERUN_PERMISSIONS, 'Re-running CI jobs');
    },

    /** The connected App's id, for pinning a required check to it; null when none. */
    appId(): ResultAsync<string | null, IssueError> {
      return deps
        .app()
        .mapErr((message) => fail('not-configured', message))
        .map((app) => app?.appId ?? null);
    },
  };
}
