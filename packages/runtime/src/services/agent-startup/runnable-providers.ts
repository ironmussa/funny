/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: application
 *
 * The providers a turn of a thread set to the automatic model may run on
 * (openspec `auto-model-routing`): those installed here that hold the agent to
 * everything the thread is limited to. A change of provider never loosens it.
 */
import { getActiveProviderSpawnRefs } from '@funny/core/agents';
import type { AgentProvider, PermissionMode } from '@funny/shared';
import { READ_ONLY_PROVIDERS, SANDBOX_AGENT_PROVIDERS } from '@funny/shared/models';
import type { ToolOverride } from '@funny/shared/tool-policy';

import {
  getAvailableProviders,
  resolveProviderAvailability,
} from '../../utils/provider-detection.js';
import type { RuntimeThreadRecord } from '../server-interfaces.js';
import { isReadOnlyThread, runsInSandbox } from '../thread-context.js';
import { effectiveToolLists, unenforceableLimits } from '../tool-policy.js';

/** The providers that hold an agent to each permission mode; any one runs `autoEdit`. */
const MODE_PROVIDERS: Record<PermissionMode, readonly string[] | 'any'> = {
  autoEdit: 'any',
  plan: ['claude', 'codex'],
  ask: ['claude', 'pi'],
  confirmEdit: ['claude', 'pi'],
  auto: ['claude'],
};

export interface RunnableProviders {
  providers: string[];
  /** Claude models the Claude Code of this runner is too old for. */
  unavailableModels: string[];
}

export interface RunnableProvidersRequest {
  thread: RuntimeThreadRecord | undefined;
  permissionMode: PermissionMode;
  override: ToolOverride;
}

export interface InstalledProviders {
  providers: string[];
  unavailableModels: string[];
}

async function installedProviders(): Promise<InstalledProviders> {
  const providers = await resolveProviderAvailability(getActiveProviderSpawnRefs());
  const claude = (await getAvailableProviders()).get('claude');
  return { providers, unavailableModels: claude?.droppedModels?.map(({ model }) => model) ?? [] };
}

export async function runnableProviders(
  { thread, permissionMode, override }: RunnableProvidersRequest,
  installed: () => Promise<InstalledProviders> = installedProviders,
): Promise<RunnableProviders> {
  const [{ providers, unavailableModels }, tools] = await Promise.all([
    installed(),
    // Only its denied tools matter here, and a saved rule never adds one.
    effectiveToolLists({ thread, projectPath: undefined, override }),
  ]);
  const byMode = MODE_PROVIDERS[permissionMode];
  const holdsThread = (id: string) => {
    // SAFETY: an id this runner detected; the checks only compare it.
    const provider = id as AgentProvider;
    if (byMode !== 'any' && !byMode.includes(id)) return false;
    if (thread && isReadOnlyThread(thread) && !READ_ONLY_PROVIDERS.includes(provider)) return false;
    if (thread && runsInSandbox(thread) && !SANDBOX_AGENT_PROVIDERS.includes(id)) return false;
    return unenforceableLimits({ provider }, tools, thread) === null;
  };
  return { providers: providers.filter(holdsThread), unavailableModels };
}
