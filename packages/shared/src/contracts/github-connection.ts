/**
 * A user's own connection to GitHub through the deployment's App (openspec
 * github-app-one-click-connect): inputs and answers of the `githubConnection`
 * tRPC procedures. No answer ever carries a credential.
 */

import { z } from 'zod';

const projectId = z.string().min(1).optional();

/** `projectId`: ask about the repository of that project, not only the account. */
export const githubConnectionStatusInput = z.object({ projectId }).strict();

/** Start the next trip to GitHub; `returnTo` is the page of funny to come back to. */
export const startGithubConnectionBody = z
  .object({ projectId, returnTo: z.string().max(500).optional() })
  .strict();

export type StartGithubConnectionBody = z.output<typeof startGithubConnectionBody>;

/** What GitHub added to the address it returned the browser to. */
export const completeGithubConnectionBody = z
  .object({
    code: z.string().min(1).max(200).optional(),
    state: z.string().max(200).optional(),
    /** `install`, `update`, or `request` when an organization's owner must approve. */
    setupAction: z.string().max(40).optional(),
  })
  .strict();

export type CompleteGithubConnectionBody = z.output<typeof completeGithubConnectionBody>;

/**
 * The one thing the user can do next, decided by the server:
 *
 * - `create-app`: no App; this user is an admin and can create it.
 * - `add-client-secret`: the App cannot connect users until an admin adds its
 *   client secret.
 * - `ask-admin`: one of the two above, for a user who is not an admin.
 * - `authorize`: connect their account.
 * - `choose-repositories`: the App does not reach the repository with their account.
 * - `waiting-approval`: an organization's owner must approve the installation.
 * - `ready`: nothing.
 */
export type GithubConnectionStep =
  | 'create-app'
  | 'add-client-secret'
  | 'ask-admin'
  | 'authorize'
  | 'choose-repositories'
  | 'waiting-approval'
  | 'ready';

export interface GithubConnectionStatus {
  step: GithubConnectionStep;
  /** The connected GitHub account, or the one whose connection ended. */
  login: string | null;
  /** The stored connection's state; null when there is none. */
  connection: 'active' | 'expired' | 'revoked' | null;
  /** `owner/name` of the project's repository, when one was asked about. */
  repo: string | null;
  /**
   * `choose-repositories` when the App is already installed on the repository's
   * account: that installation's page. GitHub does not return from it.
   */
  manageUrl?: string;
  /**
   * `choose-repositories` when the App is private and belongs to another
   * account: the App's settings page, where its owner can make it public.
   */
  makePublicUrl?: string;
}

/** Where the browser goes next. */
export interface GithubConnectionStart {
  url: string;
}

/** `github`: one more page there; `done`: back to a page of funny. */
export type GithubConnectionComplete =
  | { next: 'github'; url: string }
  | { next: 'done'; returnTo: string };
