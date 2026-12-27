/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * What a save of a factory's settings may set per flow step: the agent of each
 * step and how many runs a stage takes at once.
 */
import { MERGE_STAGE, type FactoryStepOverrides } from '@funny/shared/contracts/factory';
import { KNOWN_PROVIDER_IDS, providerModelProblem } from '@funny/shared/models';

import type { FactorySettingsError } from './factory-settings.js';

/** Each override's provider is known and its model runs on it (the runtime's rule). */
export function validateStepOverrides(
  overrides: FactoryStepOverrides | undefined,
): FactorySettingsError | null {
  if (overrides === undefined) return null;
  for (const [stepId, override] of Object.entries(overrides)) {
    if (override.provider && !KNOWN_PROVIDER_IDS.includes(override.provider)) {
      return {
        kind: 'invalid',
        message: `Step ${stepId}: unknown provider "${override.provider}"`,
      };
    }
    const problem = providerModelProblem(override.provider ?? 'claude', override.model);
    if (problem) return { kind: 'invalid', message: `Step ${stepId}: ${problem}` };
  }
  return null;
}

export function validateStageLimits(
  limits: Record<string, number> | undefined,
): FactorySettingsError | null {
  if (limits === undefined) return null;
  if (MERGE_STAGE in limits) {
    return {
      kind: 'invalid',
      message: 'The merge limit cannot be changed: merges are one at a time per repository',
    };
  }
  const invalid = Object.values(limits).some(
    (limit) => !Number.isInteger(limit) || limit < 1 || limit > 20,
  );
  return invalid ? { kind: 'invalid', message: 'A stage limit must be between 1 and 20' } : null;
}
