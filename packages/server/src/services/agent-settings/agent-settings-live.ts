/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: supporting
 * @domain type: factory
 * @domain layer: infrastructure
 *
 * The production wiring of `funny_settings_get`: the owner tools' thread facts
 * and access rule, the factory's host for the repository, and the deployment's
 * GitHub App.
 */

import { productionSandboxProviders } from '@funny/sandbox';

import { loadThreadRow, ownerToolAccess, processFactoryEngine } from '../factory/engine/index.js';
import { loadGithubAppConfig, sqlSettingsStore } from '../github-app/app-config.js';
import { createGithubAppTokenIssuer } from '../github-app/token-issuer.js';
import { userConnections } from '../github-app/user-connection.js';
import { projectAccessAllows } from '../project-access.js';
import { sandboxThreadOfRunner } from '../runner-scope.js';
import { lineHasSteerShare } from '../thread-lineage.js';
import { sandboxRunnerBuildUnavailable } from '../thread-sandboxes/sandbox-launch.js';
import { createAgentSettings, SETTINGS_TOOL_WORDS } from './agent-settings.js';
import { createOwnerSettings } from './owner-settings.js';

let live: ReturnType<typeof createAgentSettings> | null = null;

/** The settings read as the data channel's handler calls it. */
export function agentSettings(): ReturnType<typeof createAgentSettings> {
  if (live) return live;
  const registry = productionSandboxProviders();
  if (registry.isErr()) throw new Error(`sandbox provider registry: ${registry.error.kind}`);
  const issuer = createGithubAppTokenIssuer({
    app: () => loadGithubAppConfig(process.env, sqlSettingsStore),
    connectionRefused: (token) => userConnections.tokenRefused(token),
  });
  live = createAgentSettings({
    loadThread: loadThreadRow,
    hasSteerShare: lineHasSteerShare,
    sandboxThreadOfRunner,
    // As a write: a thread someone else may steer never reads the owner's settings.
    access: (thread, facts) => ownerToolAccess(thread, true, facts, SETTINGS_TOOL_WORDS),
    canView: (userId, projectId) => projectAccessAllows(userId, projectId, 'view'),
    read: createOwnerSettings({
      registry: registry.value,
      sandboxUnavailable: sandboxRunnerBuildUnavailable,
      resolveRepo: async (userId, projectId) =>
        (await processFactoryEngine.github()?.resolveRepo(userId, projectId)) ?? null,
      issueToken: (repo, ownerToken) => issuer.issue(repo, ownerToken),
    }),
  });
  return live;
}
