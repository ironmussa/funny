/**
 * @domain subdomain: Runner Infrastructure
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 *
 * Where the deployment's App is, asked as the App (openspec
 * github-app-one-click-connect, D5): whether it is installed on a repository's
 * account, and whether it can be. A private App installs only on the account
 * that owns it.
 */

import { githubAppInstallUrl, signAppJwt, type GithubFetch } from '@funny/core/github-app';
import { z } from 'zod';

import type { GithubAppConfig } from './app-config.js';

export type AppReach =
  /** `manageUrl`: the installation's page, to add repositories to it. */
  | { kind: 'installed'; manageUrl: string }
  | { kind: 'installable'; installUrl: string }
  /** Private, and another account's: `makePublicUrl` is where its owner can change that. */
  | { kind: 'private'; makePublicUrl: string };

/**
 * GitHub's settings page of an App. An organization's App has its page under
 * the organization: the personal address answers "not found" for it.
 */
export function githubAppSettingsUrl(
  slug: string,
  owner: { login: string; type?: string } | undefined,
): string {
  const settings =
    owner?.type === 'Organization'
      ? `organizations/${encodeURIComponent(owner.login)}/settings`
      : 'settings';
  return `https://github.com/${settings}/apps/${encodeURIComponent(slug)}`;
}

const appSchema = z.object({
  slug: z.string().min(1),
  owner: z.object({ login: z.string().min(1), type: z.string().optional() }),
});
const installationSchema = z.object({ html_url: z.url({ protocol: /^https$/ }) });

export function createAppReach(github: GithubFetch) {
  /** `path` as `auth`; null when GitHub answers that there is no such thing. */
  async function read<T>(path: string, auth: string | null, schema: z.ZodType<T>) {
    const res = await github(path, { auth });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path}`);
    return schema.parse(await res.json());
  }

  function appToken(app: GithubAppConfig): string {
    const jwt = signAppJwt(app.appId, app.privateKey);
    if (jwt.isErr()) throw new Error(jwt.error);
    return `Bearer ${jwt.value}`;
  }

  async function identity(app: GithubAppConfig) {
    const found = await read('/app', appToken(app), appSchema);
    if (!found) throw new Error('GitHub does not know this App');
    return found;
  }

  return {
    /** GitHub's page to install the App and pick repositories. */
    async installUrl(app: GithubAppConfig): Promise<string> {
      return githubAppInstallUrl(app.slug ?? (await identity(app)).slug);
    },

    /** How the App can reach the repositories of `account`. Rejects when GitHub cannot be asked. */
    async of(app: GithubAppConfig, account: string): Promise<AppReach> {
      const auth = appToken(app);
      const name = encodeURIComponent(account);
      const installation =
        (await read(`/users/${name}/installation`, auth, installationSchema)) ??
        (await read(`/orgs/${name}/installation`, auth, installationSchema));
      if (installation) return { kind: 'installed', manageUrl: installation.html_url };

      const { slug, owner } = await identity(app);
      // A private App's page is "not found" to anyone who is not its owner.
      const own = owner.login.toLowerCase() === account.toLowerCase();
      if (own || (await read(`/apps/${encodeURIComponent(slug)}`, null, z.unknown())) !== null) {
        return { kind: 'installable', installUrl: githubAppInstallUrl(slug) };
      }
      return { kind: 'private', makePublicUrl: `${githubAppSettingsUrl(slug, owner)}/advanced` };
    },
  };
}

export type AppReachReader = ReturnType<typeof createAppReach>;
