/**
 * The deployment's GitHub App for sandbox threads (sandbox-github-app-tokens),
 * admin only, for the `githubApp` tRPC router. GitHub's manifest callback
 * stays REST (routes/github-app-settings.ts): GitHub redirects the admin's
 * browser there.
 *
 * The manifest flow creates the deployment's App on GitHub with one click: the
 * browser posts a pre-filled manifest to GitHub, GitHub sends the admin back
 * with a one-time code, and the server exchanges it for the App's ID and
 * private key, stored encrypted, then sends the admin straight on to install
 * it. The App asks for the admin's authorization while it is installed
 * (`request_oauth_on_install`), and GitHub returns them to `/github/callback`
 * (openspec github-app-one-click-connect). The `state` is
 * single-use, expires in ten minutes and belongs to the admin who started the
 * flow.
 *
 * An App that already exists (created by hand, or by another funny) is
 * connected with its ID and a private key instead: the server asks GitHub as
 * that App (`GET /app`) before storing anything, so a key of another App or a
 * mistyped ID is refused, and the slug and owner come from GitHub.
 *
 * Built per request: the flow returns the admin to the request's origin.
 */

import { randomBytes } from 'node:crypto';

import { failure, type ApiFailure, type GithubAppPort } from '@funny/api';
import { createGithubFetch, signAppJwt, type GithubFetch } from '@funny/core/github-app';
import {
  GITHUB_APP_WEBHOOK_EVENTS,
  type GithubAppAccount,
  type GithubAppStatus,
} from '@funny/shared/contracts/github-app';
import { user } from '@funny/shared/db/schema-sqlite';
import { count } from 'drizzle-orm';
import { err, ok, type Result } from 'neverthrow';
import { z } from 'zod';

import { db } from '../../db/index.js';
import { GITHUB_APP_FORM_ORIGIN } from '../../lib/csp-origins.js';
import { log } from '../../lib/logger.js';
import {
  canConnectUsers,
  deleteGithubApp,
  loadGithubAppConfig,
  looksLikePem,
  normalizePem,
  saveGithubApp,
  sqlSettingsStore,
  type SettingsStore,
} from '../../services/github-app/app-config.js';
import { githubAppSettingsUrl } from '../../services/github-app/app-reach.js';
import type { ConnectionStore } from '../../services/github-app/connections.js';
import { createProjectRepo, type ProjectRepo } from '../../services/github-app/project-repo.js';
import { repoOwnerAccount } from '../../services/github-app/repo-owner.js';
import { APP_PERMISSIONS } from '../../services/github-app/token-issuer.js';
import {
  CONNECT_CALLBACK_PATH,
  githubTrips,
  returnPath,
  type Trips,
} from '../../services/github-app/trips.js';
import { connectionStore } from '../../services/github-app/user-connection.js';
import { getProviderKey } from '../../services/profile-service.js';
import type { RunnerPorts } from '../../services/runner-thread-launcher.js';

export interface GithubAppDeps {
  store: SettingsStore;
  env: Readonly<Record<string, string | undefined>>;
  fetch?: typeof fetch;
  api?: string;
  /** The admin's own GitHub token (Settings > Profile), to list their accounts. */
  githubToken?: (userId: string) => Promise<string | null>;
  /** The repository of a project, as the admin's own runner sees it. */
  projectRepo: ProjectRepo;
  /** How many users this server has. */
  userCount: () => Promise<number>;
  /** The trips to GitHub this server started. */
  trips: Trips;
  /** Users' connections, which end with the App they go through. */
  connections: Pick<ConnectionStore, 'removeOtherApps'>;
}

async function countUsers(): Promise<number> {
  const [row] = await db.select({ users: count() }).from(user);
  return Number(row?.users ?? 0);
}

export const defaultGithubAppDeps = (ports: Partial<RunnerPorts> = {}): GithubAppDeps => ({
  store: sqlSettingsStore,
  env: process.env,
  projectRepo: createProjectRepo(ports),
  userCount: countUsers,
  trips: githubTrips,
  connections: connectionStore,
});

/** The browser's origin, for the redirect back; only plain http(s) origins. */
export function originOf(header: string | undefined): string | null {
  if (!header) return null;
  try {
    const url = new URL(header);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === header
      ? url.origin
      : null;
  } catch {
    return null;
  }
}

const LEVEL_RANK = { read: 1, write: 2 } as const;

/** The permissions of `APP_PERMISSIONS` that `has` does not cover, as `name: level`. */
function lacking(has: Record<string, string>): string[] {
  return Object.entries(APP_PERMISSIONS)
    .filter(([name, level]) => {
      const held = has[name];
      return !(held === 'read' || held === 'write') || LEVEL_RANK[held] < LEVEL_RANK[level];
    })
    .map(([name, level]) => `${name}: ${level}`);
}

/** What GitHub says of the App: its owner, and what its permissions lack. */
interface AppOnGithub {
  owner?: { login: string; type?: string };
  /** Permissions funny asks for that the App itself does not have. */
  missingPermissions: string[];
  /** Accounts whose installation has not accepted every permission funny asks for. */
  pendingInstallations: string[];
}

/**
 * A permission set as GitHub reports it. Only `read` / `write` count as held
 * (see `lacking`), so a value of any other type reads as not held, and a
 * missing or malformed set as holding nothing.
 */
const githubPermissionsSchema = z.record(z.string(), z.string().catch('')).catch({});

/** `GET /app`: the App's own permissions, and who owns it. */
const githubAppSchema = z.object({
  permissions: githubPermissionsSchema,
  owner: z
    .object({ login: z.string().min(1), type: z.string().optional() })
    .optional()
    .catch(undefined),
});

/**
 * One installation of `GET /app/installations`. Each field falls back on its
 * own, so a malformed entry never drops the others: an account without a text
 * login is an unknown account, and missing permissions hold nothing.
 */
const githubAppInstallationSchema = z
  .object({
    account: z
      .object({ login: z.string().optional().catch(undefined) })
      .nullish()
      .catch(null),
    permissions: githubPermissionsSchema,
  })
  .catch({ account: null, permissions: {} });

/** `GET /app/installations`; an answer that is not a list holds no installation. */
const githubAppInstallationsSchema = z.array(githubAppInstallationSchema).catch([]);

/**
 * Who owns the App, and what it and its installations lack of `APP_PERMISSIONS` (`GET /app` and
 * `GET /app/installations`, as the App), e.g. an App created before the issue
 * factory needed `checks: write`, or an installation that has not accepted it
 * yet: GitHub grants a new permission to an installation only once its owner
 * accepts it. Null when GitHub could not be asked: the screen then says nothing.
 */
async function readAppOnGithub(
  github: GithubFetch,
  app: { appId: string; privateKey: string },
): Promise<AppOnGithub | null> {
  const jwt = signAppJwt(app.appId, app.privateKey);
  if (jwt.isErr()) return null;
  const get = async <T>(path: string, schema: z.ZodType<T>): Promise<T> => {
    const res = await github(path, { auth: `Bearer ${jwt.value}` });
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path}`);
    return schema.parse(await res.json());
  };
  try {
    const body = await get('/app', githubAppSchema);
    const missingPermissions = lacking(body.permissions);
    // The installations are a second question: without an answer, say what is known.
    const installations = await get(
      '/app/installations?per_page=100',
      githubAppInstallationsSchema,
    ).catch(() => []);
    const pendingInstallations = installations
      .filter((installation) => lacking(installation.permissions).length > 0)
      .map((installation) => installation.account?.login ?? 'unknown account');
    return { owner: body.owner, missingPermissions, pendingInstallations };
  } catch (error) {
    log.warn('Could not read the GitHub App permissions', {
      namespace: 'github-app',
      error: String(error),
    });
    return null;
  }
}

/** `GET /app` as the App: who it is. */
const githubAppIdentitySchema = z.object({
  id: z.number(),
  client_id: z.string().min(1).optional().catch(undefined),
  slug: z.string().min(1),
  owner: z.object({ login: z.string().min(1) }),
});

type AppIdentity =
  | { kind: 'ok'; slug: string; owner: string; clientId?: string }
  | { kind: 'refused'; message: string }
  | { kind: 'unreachable' };

/**
 * Ask GitHub who the App with this ID and key is. GitHub answers 401 when the
 * key does not belong to the ID (or the App was deleted): refused, never stored.
 */
async function appIdentity(
  github: GithubFetch,
  appId: string,
  privateKey: string,
): Promise<AppIdentity> {
  const jwt = signAppJwt(appId, privateKey);
  if (jwt.isErr()) return { kind: 'refused', message: 'The private key cannot sign a token' };
  try {
    const res = await github('/app', { auth: `Bearer ${jwt.value}` });
    if (res.status === 401 || res.status === 404) {
      return {
        kind: 'refused',
        message:
          'GitHub refused this App ID and private key: check that the key belongs to the App',
      };
    }
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for /app`);
    const body = githubAppIdentitySchema.safeParse(await res.json());
    if (!body.success) throw new Error('GitHub answered an unexpected /app body');
    if (String(body.data.id) !== appId) {
      return { kind: 'refused', message: 'The private key belongs to another App' };
    }
    return {
      kind: 'ok',
      slug: body.data.slug,
      owner: body.data.owner.login,
      clientId: body.data.client_id,
    };
  } catch (error) {
    log.warn('Could not check the GitHub App with GitHub', {
      namespace: 'github-app',
      error: String(error),
    });
    return { kind: 'unreachable' };
  }
}

/**
 * The admin's personal account plus the organizations they administer (only
 * an org admin can create an App there), read with their own token. Empty
 * when they have no token or GitHub refuses it: the form then asks for a name.
 */
async function listAccounts(github: GithubFetch, token: string): Promise<GithubAppAccount[]> {
  const get = async (path: string) => {
    const res = await github(path, { auth: `Bearer ${token}` });
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path}`);
    return res.json();
  };
  try {
    // SAFETY: GET /user answers the user object; only its optional `login` is read.
    const user = (await get('/user')) as { login?: string };
    if (!user.login) return [];
    const accounts: GithubAppAccount[] = [{ login: user.login, type: 'user' }];
    // A classic token without read:org gets 403 here: still offer the personal account.
    // SAFETY: GET /user/memberships/orgs answers an array of memberships (or [] on
    // failure); only optional fields are read, through `?.`.
    const memberships = (await get('/user/memberships/orgs?state=active&per_page=100').catch(
      () => [],
    )) as { role?: string; organization?: { login?: string } }[];
    for (const m of memberships) {
      if (m.role === 'admin' && m.organization?.login) {
        accounts.push({ login: m.organization.login, type: 'org' });
      }
    }
    return accounts;
  } catch (error) {
    log.warn('Could not list GitHub accounts for the App setup', {
      namespace: 'github-app',
      error: String(error),
    });
    return [];
  }
}

/** GitHub's limit on an App's name. */
const APP_NAME_MAX = 34;

/**
 * App names are unique across GitHub, and every local install would propose
 * the same one, so the name ends in four random characters.
 */
function proposedAppName(host: string): string {
  const suffix = randomBytes(2).toString('hex');
  const label = host.split('.')[0]?.replace(/[^A-Za-z0-9-]/g, '') || 'server';
  return `${`funny-${label}`.slice(0, APP_NAME_MAX - suffix.length - 1)}-${suffix}`;
}

function buildGithubAppManifest(origin: string, isPublic: boolean) {
  const host = new URL(origin).hostname;
  const isLocalOrigin = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  return {
    name: proposedAppName(host),
    url: origin,
    description:
      "Short-lived, single-repository tokens for funny sandbox threads (git and gh), so the owner's personal access token never enters a sandbox; and the issue factory's regression proof check.",
    hook_attributes: isLocalOrigin
      ? undefined
      : { url: `${origin}/api/webhooks/github`, active: true },
    redirect_url: `${origin}/api/settings/github-app/callback`,
    callback_urls: [`${origin}${CONNECT_CALLBACK_PATH}`],
    request_oauth_on_install: true,
    public: isPublic,
    default_permissions: APP_PERMISSIONS,
    default_events: isLocalOrigin ? [] : [...GITHUB_APP_WEBHOOK_EVENTS],
  };
}

export function createGithubAppPort(
  deps: GithubAppDeps,
  originHeader: string | undefined,
): GithubAppPort {
  const github = createGithubFetch({ fetch: deps.fetch, api: deps.api, userAgent: 'funny' });
  const githubToken = deps.githubToken ?? ((userId) => getProviderKey(userId, 'github'));

  async function status(): Promise<Result<GithubAppStatus, ApiFailure>> {
    const config = await loadGithubAppConfig(deps.env, deps.store);
    if (config.isErr()) {
      return ok({ configured: false, source: 'environment' as const, error: config.error });
    }
    const app = config.value;
    if (!app) return ok({ configured: false, source: 'none' as const });
    const onGithub = await readAppOnGithub(github, app);
    const status: GithubAppStatus = {
      configured: true,
      source: app.source,
      appId: app.appId,
      slug: app.slug,
      owner: app.owner,
      installUrl: app.slug ? `https://github.com/apps/${app.slug}/installations/new` : null,
      settingsUrl: app.slug ? githubAppSettingsUrl(app.slug, onGithub?.owner) : null,
      webhooksEnabled: Boolean(app.webhookSecret),
      userConnections: canConnectUsers(app),
      createdOrigin: app.origin ?? undefined,
    };
    // Absent when GitHub could not be asked: the screen then says nothing.
    if (onGithub) {
      status.missingPermissions = onGithub.missingPermissions;
      status.pendingInstallations = onGithub.pendingInstallations;
    }
    return ok(status);
  }

  /** The stored App (null: none, or unreadable), refused when server variables set it. */
  async function replaceableApp() {
    const existing = await loadGithubAppConfig(deps.env, deps.store);
    const app = existing.isOk() ? existing.value : null;
    return app?.source === 'environment'
      ? err(failure(409, 'The GitHub App is configured through server variables'))
      : ok(app);
  }

  /** The App this key signs for on GitHub, or why it cannot be connected. */
  async function checkedApp(appId: string, rawKey: string | undefined) {
    if (!rawKey) return err(failure(400, 'The private key is required for another App'));
    const privateKey = normalizePem(rawKey).trim();
    if (!looksLikePem(privateKey)) {
      return err(failure(400, 'The private key is not a PEM private key'));
    }
    const identity = await appIdentity(github, appId, privateKey);
    if (identity.kind === 'refused') return err(failure(400, identity.message));
    if (identity.kind === 'unreachable') {
      return err(failure(502, 'GitHub could not be asked about the App. Try again.'));
    }
    return ok({ privateKey, identity });
  }

  return {
    status,

    async accounts(userId, projectId) {
      const proposal = async () => {
        const repo = projectId ? await deps.projectRepo(userId, projectId) : null;
        return repo ? repoOwnerAccount(github, repo) : null;
      };
      const [token, proposed, users] = await Promise.all([
        githubToken(userId),
        proposal(),
        deps.userCount(),
      ]);
      const accounts = token ? await listAccounts(github, token) : [];
      return ok({ accounts, hasToken: !!token, proposed, otherUsers: users > 1 });
    },

    async startManifest(userId, { target, org, public: isPublic, projectId, returnTo }) {
      const replaceable = await replaceableApp();
      if (replaceable.isErr()) return err(replaceable.error);
      const origin = originOf(originHeader);
      if (!origin) return err(failure(400, 'Missing or invalid Origin'));

      const state = await deps.trips.begin({
        kind: 'create-app',
        userId,
        origin,
        returnTo: returnPath(returnTo),
        projectId: projectId ?? null,
      });
      const action =
        target === 'org'
          ? `${GITHUB_APP_FORM_ORIGIN}/organizations/${org}/settings/apps/new?state=${state}`
          : `${GITHUB_APP_FORM_ORIGIN}/settings/apps/new?state=${state}`;
      const manifest = buildGithubAppManifest(origin, isPublic ?? (await deps.userCount()) > 1);
      return ok({ action, manifest: JSON.stringify(manifest), state });
    },

    async connectExisting(userId, { appId, privateKey: givenKey, clientSecret }) {
      const stored = await replaceableApp();
      if (stored.isErr()) return err(stored.error);
      // The connected App's own key serves to add a client secret to it.
      const storedKey = stored.value?.appId === appId ? stored.value.privateKey : undefined;
      const checked = await checkedApp(appId, givenKey ?? storedKey);
      if (checked.isErr()) return err(checked.error);
      const { privateKey, identity } = checked.value;
      if (clientSecret && !identity.clientId) {
        return err(failure(502, 'GitHub did not answer the client ID of the App'));
      }
      const saved = await saveGithubApp(deps.store, {
        appId,
        slug: identity.slug,
        owner: identity.owner,
        privateKey,
        clientId: identity.clientId,
        clientSecret,
      });
      if (saved.isErr()) return err(failure(500, saved.error));
      await deps.connections.removeOtherApps(appId);
      log.info('Existing GitHub App connected', {
        namespace: 'github-app',
        userId,
        appId,
        slug: identity.slug,
        owner: identity.owner,
      });
      return status();
    },

    async disconnect() {
      const deleted = await deleteGithubApp(deps.store);
      if (deleted.isErr()) return err(failure(500, deleted.error));
      await deps.connections.removeOtherApps(null);
      return ok({ ok: true as const });
    },
  };
}
