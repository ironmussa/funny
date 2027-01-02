/**
 * What an automation has to be so that its runs can start, whether a member
 * writes it in funny or a file of the repository defines it.
 *
 * @domain subdomain: Automation
 * @domain type: domain-service
 * @domain layer: domain
 */

import {
  AUTOMATION_PROVIDERS,
  isAutoModel,
  READ_ONLY_PROVIDERS,
  SANDBOX_AGENT_PROVIDERS,
} from '@funny/shared/models';

import { scheduleProblem } from './schedules.js';

/**
 * A schedule the scheduler could not run is refused on save, so an automation
 * never sits enabled without running (track-user-and-scheduled-actions, D1).
 */
export function scheduleRefusal(schedule: string): string | null {
  const reason = scheduleProblem(schedule);
  return reason ? `"${schedule}" is not a valid cron schedule: ${reason}` : null;
}

/**
 * A provider funny cannot hold to read-only is refused: each run would only
 * fail to start (`deniedToolsProviderProblem` on the runner). With a check or a
 * skill the agent gets files as role inputs, which only a read-only thread
 * takes (openspec repo-automations, D6).
 */
export function providerRefusal(provider: string, givenFiles: boolean): string | null {
  if (!AUTOMATION_PROVIDERS.includes(provider)) {
    return (
      `Automations are read-only, and funny cannot hold ${provider} to that. ` +
      `Use ${AUTOMATION_PROVIDERS.join(', ')}.`
    );
  }
  if (!givenFiles || READ_ONLY_PROVIDERS.some((id) => id === provider)) return null;
  return (
    `An automation with a check or a skill runs its agent in a read-only thread, which ` +
    `${provider} does not have. Use ${READ_ONLY_PROVIDERS.join(' or ')}.`
  );
}

/** The automatic model is for a person's threads: a run has one chosen model. */
export function modelRefusal(model: string | undefined): string | null {
  return isAutoModel(model) ? 'An automation cannot run on Auto. Choose a model.' : null;
}

/** A provider that cannot run in the place is refused: a run never moves to another one. */
export function placeRefusal(runsIn: string | undefined, provider: string): string | null {
  if (runsIn !== 'sandbox' || SANDBOX_AGENT_PROVIDERS.includes(provider)) return null;
  return (
    `A sandbox cannot run ${provider}. Use ${SANDBOX_AGENT_PROVIDERS.join(', ')}, ` +
    'or run the automation in a worktree.'
  );
}
