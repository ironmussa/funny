/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * The factory's stage agents as its settings store and check them (openspec
 * factory-stage-agents): the stored JSON read back, and what a save may set.
 */
import {
  canRunReadOnly,
  factoryStageAgentsSchema,
  isReadOnlyStage,
  type FactoryOwnStage,
  type FactoryStageAgents,
} from '@funny/shared/contracts/factory';
import { parseStoredJson } from '@funny/shared/json-validation';
import {
  KNOWN_PROVIDER_IDS,
  providerModelProblem,
  READ_ONLY_PROVIDERS,
} from '@funny/shared/models';

/** The stored stage agents; a value that no longer parses reads as none. */
export function parseStageAgents(raw: string | null): FactoryStageAgents {
  if (!raw) return {};
  const parsed = parseStoredJson(factoryStageAgentsSchema, raw, 'factory_settings.stage_agents');
  return parsed.ok ? parsed.value : {};
}

/**
 * Why a save's stage agents are refused, or null: each provider is known, its
 * model runs on it, and a read-only stage's provider can be held to reading.
 */
export function stageAgentsProblem(
  agents: FactoryStageAgents | undefined,
): { kind: 'invalid'; message: string } | null {
  if (agents === undefined) return null;
  for (const [stage, choice] of Object.entries(agents)) {
    // A model without a provider runs on the project's provider, checked at launch.
    if (!choice?.provider) continue;
    const message = choiceProblem(stage, choice.provider, choice.model);
    if (message) return { kind: 'invalid', message };
  }
  return null;
}

function choiceProblem(stage: string, provider: string, model: string | undefined): string | null {
  if (!KNOWN_PROVIDER_IDS.includes(provider)) {
    return `Stage ${stage}: unknown provider "${provider}"`;
  }
  // SAFETY: the input schema only accepts the catalog's stage ids as keys.
  if (isReadOnlyStage(stage as FactoryOwnStage) && !canRunReadOnly(provider)) {
    return `Stage ${stage} runs read-only, which only ${READ_ONLY_PROVIDERS.join(' and ')} can be held to; "${provider}" cannot`;
  }
  const problem = providerModelProblem(provider, model);
  return problem ? `Stage ${stage}: ${problem}` : null;
}
