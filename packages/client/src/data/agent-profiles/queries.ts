import type {
  AgentExecutionProfileResponse,
  ProjectAgentProfileBindingResponse,
} from '@funny/shared';

import { agentExecutionProfilesApi } from '@/lib/api/agent-execution-profiles';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

/**
 * The caller's agent execution profiles and the one bound to each project (the
 * one a new thread or follow-up in that project runs with). Request-shaped with
 * no realtime event: every profile or binding write refreshes them.
 */

const PROFILES_KEY = ['agent-profiles'] as const;
const BINDING_KEY = 'agent-profile-binding';
const bindingKey = (projectId: string) => [BINDING_KEY, projectId] as const;

export function agentProfilesQuery() {
  return {
    queryKey: PROFILES_KEY,
    queryFn: async (): Promise<AgentExecutionProfileResponse[]> =>
      (await unwrapResult(agentExecutionProfilesApi.listAgentExecutionProfiles())).profiles,
    staleTime: 60_000,
  };
}

export function projectAgentProfileQuery(projectId: string) {
  return {
    queryKey: bindingKey(projectId),
    queryFn: (): Promise<ProjectAgentProfileBindingResponse> =>
      unwrapResult(agentExecutionProfilesApi.getProjectAgentProfileBinding(projectId)),
    staleTime: 60_000,
    enabled: projectId !== '',
  };
}

/** Record the binding the server confirmed for a project. */
export function writeProjectAgentProfile(
  binding: ProjectAgentProfileBindingResponse,
  layer: DataLayer = getDataLayer(),
): void {
  if (layer.disposed) return;
  layer.queryClient.setQueryData(bindingKey(binding.projectId), binding);
}

/**
 * Re-read the profile list and every project's binding (a profile create,
 * rename or delete changes the list and may touch every binding).
 */
export function refreshProjectAgentProfiles(layer: DataLayer = getDataLayer()): void {
  if (layer.disposed) return;
  void layer.queryClient.invalidateQueries({ queryKey: PROFILES_KEY });
  void layer.queryClient.invalidateQueries({ queryKey: [BINDING_KEY] });
}
