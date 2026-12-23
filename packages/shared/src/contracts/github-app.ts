/**
 * The deployment's GitHub App for sandbox threads (sandbox-github-app-tokens),
 * admin only: inputs and answers of the `githubApp` tRPC procedures. GitHub's
 * manifest callback (`GET /api/settings/github-app/callback`) stays REST: the
 * admin's browser is redirected there by GitHub.
 */

import { z } from 'zod';

/** Start GitHub's App manifest flow under a personal account or an organization. */
export const startGithubAppManifestBody = z
  .object({
    /** A personal account (`user`) or an organization (`org`). */
    target: z.enum(['user', 'org']),
    org: z
      .string()
      .regex(/^[A-Za-z0-9-]{1,39}$/)
      .optional(),
    /**
     * Whether accounts other than the App's owner can install it. By default,
     * when this server has more than one user.
     */
    public: z.boolean().optional(),
    /** The project the admin started from: its repository's account is where the trip goes on. */
    projectId: z.string().min(1).optional(),
    /** The page of funny to come back to at the end of the trip. */
    returnTo: z.string().max(500).optional(),
  })
  .strict()
  .refine((v) => v.target === 'user' || !!v.org, { message: 'org is required' });

export type StartGithubAppManifestBody = z.output<typeof startGithubAppManifestBody>;

/**
 * Connect an App that already exists on GitHub: its numeric ID and a private
 * key generated in its settings (PEM; one-line `\n` escapes accepted). The
 * server checks with GitHub that they belong together before storing them.
 * With the App's client secret, users can also connect their own account
 * through it; for the App already connected, the secret alone is enough.
 */
export const connectExistingGithubAppBody = z
  .object({
    appId: z
      .string()
      .trim()
      .regex(/^\d{1,12}$/, 'The App ID is a number'),
    privateKey: z.string().min(1).max(16_000).optional(),
    clientSecret: z.string().trim().min(1).max(200).optional(),
  })
  .strict()
  .refine((v) => !!v.privateKey || !!v.clientSecret, { message: 'privateKey is required' });

export type ConnectExistingGithubAppBody = z.output<typeof connectExistingGithubAppBody>;

/** Webhook events the issue factory listens for on the GitHub App. */
export const GITHUB_APP_WEBHOOK_EVENTS = [
  'issues',
  'pull_request',
  'check_suite',
  'issue_comment',
] as const;

export interface GithubAppStatus {
  configured: boolean;
  source: 'environment' | 'database' | 'none';
  appId?: string;
  slug?: string | null;
  owner?: string | null;
  installUrl?: string | null;
  settingsUrl?: string | null;
  /** Whether a webhook secret is configured (env `GITHUB_APP_WEBHOOK_SECRET` or stored). */
  webhooksEnabled?: boolean;
  /**
   * Whether users can connect their own account through the App: its client ID
   * and secret are known. False for an App connected before connections existed.
   */
  userConnections?: boolean;
  /** The address funny created the App from: its callbacks only work there. */
  createdOrigin?: string;
  /**
   * Permissions funny asks for that the App does not have, as `name: level`
   * (e.g. `checks: write`, which the issue factory needs to publish its
   * regression proof check). Absent when they could not be read.
   */
  missingPermissions?: string[];
  /**
   * Accounts whose installation has not accepted every permission funny asks
   * for: GitHub grants a permission added to the App only once the
   * installation's owner accepts it. Absent when they could not be read.
   */
  pendingInstallations?: string[];
  error?: string;
}

/** A GitHub account the admin can create the App under. */
export interface GithubAppAccount {
  login: string;
  type: 'user' | 'org';
}

export interface GithubAppAccounts {
  accounts: GithubAppAccount[];
  /** Whether the admin saved a GitHub token (Settings > Profile) to list them with. */
  hasToken: boolean;
  /** The account that owns the project's repository, when a project was named. */
  proposed: GithubAppAccount | null;
  /** Whether this server has other users, who would connect through the App too. */
  otherUsers: boolean;
}

/** `projectId`: propose the account that owns that project's repository. */
export const githubAppAccountsInput = z
  .object({ projectId: z.string().min(1).optional() })
  .strict()
  .optional();

/** Where the browser posts the manifest (`action`), and the single-use `state`. */
export interface GithubAppManifestStart {
  action: string;
  manifest: string;
  state: string;
}
