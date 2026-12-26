/**
 * Whether an automation's runs can have a sandbox (openspec automation-workspace,
 * D8). Asked when a member chooses the place and again at each run, since the
 * sandbox is the member's own setting of the project and may change.
 *
 * @domain subdomain: Automation
 * @domain type: app-service
 * @domain layer: application
 */

import { productionSandboxProviders } from '@funny/sandbox';
import { sandboxVariantRunsReadOnly } from '@funny/shared/sandbox-variant';

import { placeRefusal } from './automation-rules.js';
import { createInfraConnectionService } from './thread-sandboxes/infra-connections.js';
import { createProjectSandboxSettingsService } from './thread-sandboxes/project-sandbox-settings.js';

export interface PlacedAutomation {
  userId: string;
  projectId: string;
  provider: string;
  runsIn: string | undefined;
}

/** Why the automation cannot run in its place, or null. */
export async function sandboxRefusal(automation: PlacedAutomation): Promise<string | null> {
  const { userId, projectId, provider, runsIn } = automation;
  if (runsIn !== 'sandbox') return null;
  const refused = placeRefusal(runsIn, provider);
  if (refused) return refused;
  const registry = productionSandboxProviders();
  if (registry.isErr()) return 'Sandboxes are not available on this server.';
  const settings = createProjectSandboxSettingsService(
    createInfraConnectionService(registry.value),
  );
  const sandbox = await settings.forThread(userId, projectId);
  if (sandbox.isErr())
    return `Your sandbox for this project could not be read: ${sandbox.error.message}`;
  if (!sandbox.value?.connectionId) {
    return 'You have no sandbox for this project: choose one in the project settings, or run the automation in a worktree.';
  }
  return sandboxVariantRunsReadOnly(sandbox.value.variant)
    ? null
    : 'An automation only reads, and a Windows sandbox cannot hold its agent to that: choose a Linux one in the project settings.';
}
