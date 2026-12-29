import type { SpawnRequestView } from '@/lib/api/spawn-requests';

import { useDataQuery } from '../hooks';
import { spawnRequestQuery } from './queries';

interface SpawnRequestRead {
  request: SpawnRequestView | undefined;
  /** Reading it failed (not found, or no access). */
  failed: boolean;
}

/** A spawn request as its card shows it, with whether reading it failed. */
export function useSpawnRequest(threadId: string, requestId: string): SpawnRequestRead {
  const { data, isError } = useDataQuery({
    ...spawnRequestQuery(threadId, requestId),
    enabled: !!threadId,
  });
  return { request: data, failed: isError };
}
