/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 *
 * Gathers what `funny_settings_get` answers, field by field, from the services
 * that own each setting. A credential is read only to say whether it is there
 * (and can be decrypted); its value goes no further than that comparison.
 */

import type { SandboxProviderRegistry } from '@funny/sandbox';
import type { AgentSettings } from '@funny/shared/contracts/agent-settings';
import { PROVIDER_KEY_REGISTRY } from '@funny/shared/models';
import { eq } from 'drizzle-orm';
import type { ResultAsync } from 'neverthrow';

import { db } from '../../db/index.js';
import { projects } from '../../db/schema.js';
import { createFactorySettingsService } from '../factory/settings/index.js';
import { accessCapToken } from '../github-app/access-cap-token.js';
import type { IssueError, RepoToken } from '../github-app/token-issuer.js';
import { ANTHROPIC_CREDENTIAL_KEY_ID } from '../llm-proxy/anthropic-adapter.js';
import { getProfile, getProviderKey } from '../profile-service.js';
import {
  createInfraConnectionService,
  type InfraConnectionView,
} from '../thread-sandboxes/infra-connections.js';
import {
  createProjectSandboxSettingsService,
  type ProjectSandboxView,
} from '../thread-sandboxes/project-sandbox-settings.js';

export interface OwnerSettingsSources {
  registry: SandboxProviderRegistry;
  /** Why no sandbox of this server can start, or null. */
  sandboxUnavailable(): Promise<string | null>;
  /** The project's `owner/name` on GitHub, or null when it cannot be told. */
  resolveRepo(userId: string, projectId: string): Promise<string | null>;
  /** The GitHub App's token for a repository, capped by the owner's access. */
  issueToken(repo: string, ownerToken: string | null): ResultAsync<RepoToken, IssueError>;
}

type GithubAccess = AgentSettings['githubApp']['access'];
type SandboxConnection = AgentSettings['sandbox']['connection'];

/** Keys reported on their own, not in the provider list. */
const NAMED_KEYS: ReadonlySet<string> = new Set(['github', ANTHROPIC_CREDENTIAL_KEY_ID]);

/** The value, or a throw the service answers as "could not be read". */
async function valueOf<T, E extends { message: string }>(pending: ResultAsync<T, E>): Promise<T> {
  const result = await pending;
  if (result.isErr()) throw new Error(result.error.message);
  return result.value;
}

/** A URL in the message may carry a user and a password. */
const withoutUrlCredentials = (message: string) => message.replace(/\/\/[^/\s]*@/g, '//');

async function projectDefaults(projectId: string) {
  const [row] = await db
    .select({
      name: projects.name,
      provider: projects.defaultProvider,
      model: projects.defaultModel,
      effort: projects.defaultEffort,
      permissionMode: projects.defaultPermissionMode,
    })
    .from(projects)
    .where(eq(projects.id, projectId));
  return row ?? null;
}

async function credentialPresence(
  userId: string,
  github: boolean,
): Promise<AgentSettings['credentials']> {
  const [profile, claude] = await Promise.all([
    getProfile(userId),
    getProviderKey(userId, ANTHROPIC_CREDENTIAL_KEY_ID),
  ]);
  const configured = profile?.providerKeys ?? {};
  return {
    claudeForSandboxes: claude !== null,
    github,
    providers: PROVIDER_KEY_REGISTRY.filter(({ id }) => !NAMED_KEYS.has(id)).map(({ id }) => ({
      id,
      configured: configured[id] === true,
    })),
  };
}

async function factorySwitch(userId: string, projectId: string): Promise<AgentSettings['factory']> {
  const factory = await valueOf(createFactorySettingsService().get(userId, projectId));
  return { enabled: factory?.enabled ?? false, flow: factory?.flowName ?? null };
}

export function createOwnerSettings(sources: OwnerSettingsSources) {
  const connections = createInfraConnectionService(sources.registry);
  const projectSandboxes = createProjectSandboxSettingsService(connections);

  async function chosenConnection(
    userId: string,
    chosen: ProjectSandboxView | null,
    owned: InfraConnectionView[],
  ): Promise<SandboxConnection> {
    if (!chosen?.connectionId) return null;
    const connection = owned.find(({ id }) => id === chosen.connectionId);
    const machine = { size: chosen.sizeId || null, variant: chosen.variant };
    if (!connection) return { label: null, provider: null, status: 'missing', ...machine };
    const provider = await connections.providerFor(userId, connection.id);
    return {
      label: connection.label,
      provider: connection.provider,
      status: provider.isOk() ? 'ready' : 'unusable',
      ...machine,
    };
  }

  /** What the GitHub App can do on the repository. A failure is an answer, not an error. */
  async function githubAccess(
    userId: string,
    projectId: string,
    ownerToken: string | null,
  ): Promise<GithubAccess> {
    const repo = await sources.resolveRepo(userId, projectId).catch(() => null);
    if (!repo) return 'repository-unknown';
    const token = await sources.issueToken(repo, ownerToken);
    if (token.isOk()) return token.value.level;
    return token.error.kind === 'github-error' ? 'unknown' : token.error.kind;
  }

  async function sandboxSettings(
    userId: string,
    chosen: ProjectSandboxView | null,
  ): Promise<AgentSettings['sandbox']> {
    const [owned, unavailable] = await Promise.all([
      valueOf(connections.list(userId)),
      sources.sandboxUnavailable(),
    ]);
    return {
      connection: await chosenConnection(userId, chosen, owned),
      factorySandbox: chosen?.factorySandbox ?? false,
      // Never the account label: providers fill it with an email or a name.
      connections: owned.map(({ label, provider, lastValidatedAt }) => ({
        label,
        provider,
        lastValidatedAt,
      })),
      unavailable: unavailable && withoutUrlCredentials(unavailable),
    };
  }

  return async function ownerSettings(
    userId: string,
    projectId: string,
  ): Promise<AgentSettings | null> {
    const project = await projectDefaults(projectId);
    if (!project) return null;
    const [chosen, ownerToken] = await Promise.all([
      valueOf(projectSandboxes.forThread(userId, projectId)),
      accessCapToken(userId, projectId),
    ]);
    const [sandbox, credentials, access, factory] = await Promise.all([
      sandboxSettings(userId, chosen),
      credentialPresence(userId, ownerToken !== null),
      githubAccess(userId, projectId, ownerToken),
      factorySwitch(userId, projectId),
    ]);
    return {
      // projects.default_mode is legacy: the member's own row decides.
      project: { ...project, newThreadMode: chosen?.mode ?? null },
      sandbox,
      credentials,
      githubApp: { access },
      factory,
    };
  };
}
