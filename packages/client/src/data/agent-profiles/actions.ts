import type { ProjectAgentProfileBindingResponse } from '@funny/shared';
import type { DomainError } from '@funny/shared/errors';
import type { ResultAsync } from 'neverthrow';

import { agentExecutionProfilesApi } from '@/lib/api/agent-execution-profiles';

import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { writeProjectAgentProfile } from './queries';

/**
 * Bind a profile to the project for the caller (`null`: the runner's default
 * login). Not optimistic: readers keep the previous binding until the server
 * confirms, then see the binding it returns. The caller shows the error.
 */
export function setProjectAgentProfile(
  projectId: string,
  profileId: string | null,
  layer: DataLayer = getDataLayer(),
): ResultAsync<ProjectAgentProfileBindingResponse, DomainError> {
  return agentExecutionProfilesApi
    .updateProjectAgentProfileBinding(projectId, { profileId })
    .map((binding) => {
      writeProjectAgentProfile(binding, layer);
      return binding;
    });
}
