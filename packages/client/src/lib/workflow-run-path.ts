import type { WorkflowRunSummary } from '@funny/shared/contracts/workflow-runs';

import { buildPath } from '@/lib/url';

/** The query parameter of the Workflows view that names the run it shows. */
export const RUN_PARAM = 'run';

/** The Workflows view of a run's project, showing the run. */
export const workflowRunPath = ({ id, projectId }: Pick<WorkflowRunSummary, 'id' | 'projectId'>) =>
  buildPath(`/projects/${projectId}/workflows?${RUN_PARAM}=${encodeURIComponent(id)}`);
