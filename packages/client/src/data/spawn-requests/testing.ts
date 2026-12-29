import type { SpawnRequestView } from '@/lib/api/spawn-requests';

import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { spawnRequestKey } from './queries';

/** A spawn request as the server answers it, for tests and stories. */
export function buildSpawnRequest(overrides: Partial<SpawnRequestView> = {}): SpawnRequestView {
  return {
    id: 'spawn-1',
    threadId: 'thread-1',
    projectId: 'p-funny',
    projectName: 'funny',
    runnerName: 'workstation',
    title: 'Summary and file path in funny_read_thread',
    prompt: 'Add a summary to funny_read_thread.\n\nDo not commit before I ask.',
    mode: 'local',
    model: '',
    state: 'pending',
    createdAt: '2026-12-29T10:00:00.000Z',
    expiresAt: '2026-12-30T10:00:00.000Z',
    startedThreadId: null,
    canAnswer: true,
    ...overrides,
  };
}

/** Put a request in the session's cache, as if the server had answered it. */
export function seedSpawnRequest(view: SpawnRequestView, layer: DataLayer = getDataLayer()) {
  layer.queryClient.setQueryData(spawnRequestKey(view.threadId, view.id), view);
}
