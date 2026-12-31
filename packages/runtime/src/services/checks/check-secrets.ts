/**
 * @domain subdomain: Agent Checks
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * The project secrets a check declares in `.funny.json` (`secrets`: names). The
 * server decides which ones the thread receives, as at an agent's start, so a
 * check never gets one its agent does not have.
 */
import type { SecretValue } from '@funny/shared/project-secrets';

import { loadProjectSecrets } from '../agent-startup/project-secrets.js';
import { getServices } from '../service-registry.js';
import { receivesProjectSecrets } from '../thread-context.js';
import type { CheckPlan } from './toolchain.js';

export interface CheckSecrets {
  values: SecretValue[];
  /** What the agent is told about the ones that are missing. */
  notes: string[];
}

/** The secrets `plan` names that the thread receives; the run goes on without the others. */
export async function checkSecrets(threadId: string, plan: CheckPlan): Promise<CheckSecrets> {
  const names = new Set(plan.steps.flatMap((step) => step.secrets ?? []));
  if (names.size === 0) return { values: [], notes: [] };
  const without = `The check ran without ${[...names].join(', ')}`;
  const thread = await getServices().threads.getThread(threadId);
  if (!thread || !receivesProjectSecrets(thread)) {
    return { values: [], notes: [`${without}: this thread gets no project secrets.`] };
  }
  const loaded = await loadProjectSecrets(threadId);
  if (loaded.isErr()) {
    return { values: [], notes: [`${without}. ${loaded.error}`] };
  }
  const values = loaded.value.filter(({ name }) => names.has(name));
  for (const { name } of values) names.delete(name);
  const missing = [...names].join(', ');
  return {
    values,
    notes: missing
      ? [`The check ran without ${missing}: add it in Project settings > Secrets.`]
      : [],
  };
}
