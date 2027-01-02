import { teamApi } from '@/lib/api/team';

import { unwrapResult } from '../query-client';

/**
 * Whether the server has its own classifier for the automatic model (openspec
 * auto-model-routing), for a user without a model that can judge.
 * It changes only when its admin installs the router, so one read per page
 * load is enough.
 */
export const modelRouterQuery = {
  queryKey: ['model-router'] as const,
  queryFn: (): Promise<{ available: boolean }> => unwrapResult(teamApi.getModelRouter()),
  staleTime: Infinity,
};
