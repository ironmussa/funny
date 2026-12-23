/**
 * What a thread's agent may see of its owner's funny settings
 * (`funny_settings_get`, data operation `data:get_settings`).
 *
 * This schema is the allowlist: the server parses its answer through it before
 * sending, so a field that is not named here never leaves. Nothing here holds
 * a value, a token, an email or an account name: a credential is only
 * configured or not.
 */

import { z } from 'zod';

import { SANDBOX_VARIANTS } from '../sandbox-variant.js';

/** What the deployment's GitHub App can do on the project's repository for the owner. */
const GITHUB_ACCESS = [
  'write',
  'read',
  /** The owner has no GitHub connection or token, or their token does not reach the repository. */
  'no-access',
  /** The owner's GitHub connection cannot see the repository; GitHub does not say why. */
  'not-reachable',
  'not-installed',
  'not-configured',
  /** The project's runner is offline, or its remote is not on GitHub. */
  'repository-unknown',
  /** GitHub could not be asked. */
  'unknown',
] as const;

const CONNECTION_STATUS = [
  'ready',
  /** Its stored credential or configuration cannot be used. */
  'unusable',
  /** The project names a connection that no longer exists. */
  'missing',
] as const;

export const agentSettingsSchema = z.object({
  /** Null means nothing was chosen: funny's own default applies. */
  project: z.object({
    name: z.string(),
    /** Where the owner's new threads run. */
    newThreadMode: z.enum(['local', 'worktree', 'sandbox']).nullable(),
    provider: z.string().nullable(),
    model: z.string().nullable(),
    effort: z.string().nullable(),
    permissionMode: z.string().nullable(),
  }),
  sandbox: z.object({
    /** The connection the project's sandboxes use, or null when none is chosen. */
    connection: z
      .object({
        label: z.string().nullable(),
        provider: z.string().nullable(),
        status: z.enum(CONNECTION_STATUS),
        size: z.string().nullable(),
        variant: z.enum(SANDBOX_VARIANTS),
      })
      .nullable(),
    /** The owner's issue factory runs its threads in this sandbox. */
    factorySandbox: z.boolean(),
    /** Every provider connection of the owner. */
    connections: z.array(
      z.object({
        label: z.string(),
        provider: z.string(),
        lastValidatedAt: z.string().nullable(),
      }),
    ),
    /** Why no sandbox of this server can start now, or null when they can. */
    unavailable: z.string().nullable(),
  }),
  credentials: z.object({
    /** The Claude credential sandbox agents use through the server. */
    claudeForSandboxes: z.boolean(),
    /** A GitHub connection or token of the owner that applies to this project. */
    github: z.boolean(),
    /** The other provider keys funny knows, by id. */
    providers: z.array(z.object({ id: z.string(), configured: z.boolean() })),
  }),
  githubApp: z.object({ access: z.enum(GITHUB_ACCESS) }),
  factory: z.object({ enabled: z.boolean(), flow: z.string().nullable() }),
});

export type AgentSettings = z.infer<typeof agentSettingsSchema>;
