import type { WorkflowSummary } from '@funny/shared/types/workflows';

import { api } from '@/lib/api';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

/**
 * A project's workflow list (`GET /workflows?projectId=`) as one shared query
 * per project. Every composer offers it in its `/` menu, and each one used to
 * fetch its own copy when it mounted: a grid of six threads of one project
 * asked six times for the same list.
 */

/** Workflows change when a file under `.funny/workflows` is saved. */
const WORKFLOWS_STALE_MS = 30_000;

function projectWorkflowsKey(projectId: string) {
  return ['project-workflows', projectId] as const;
}

/** The project's workflows, fetched unless fresh; empty when the request fails. */
export function fetchProjectWorkflows(
  projectId: string,
  layer: DataLayer = getDataLayer(),
): Promise<WorkflowSummary[]> {
  return layer.queryClient
    .fetchQuery({
      queryKey: projectWorkflowsKey(projectId),
      queryFn: () => unwrapResult(api.listWorkflows(projectId)).then((r) => r.workflows),
      staleTime: WORKFLOWS_STALE_MS,
    })
    .catch(() => []);
}

/** After a workflow was saved: the next reader fetches the list again. */
export function invalidateProjectWorkflows(
  projectId: string,
  layer: DataLayer = getDataLayer(),
): void {
  void layer.queryClient.invalidateQueries({ queryKey: projectWorkflowsKey(projectId) });
}
