import type { AgentResourcesResult } from '@funny/shared';
import { THREAD_CONTEXT_HEADER } from '@funny/shared/thread-context';

import { api } from '@/lib/api';
import { threadContextHeaders } from '@/lib/api/_core';
import { canOpenOnHost } from '@/lib/thread-variant';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';
import { readThreadRow } from '../threads/read';

/**
 * The skills and slash commands a composer offers in its `/` menu
 * (`GET /skills/resources`) as shared queries. Every composer loads them when
 * it mounts, and each one used to fetch its own copy: a grid of six threads of
 * one project asked six times, with the same project, provider and model.
 */

/** Skills change when a file under `.claude` or a plugin changes. */
const RESOURCES_STALE_MS = 30_000;

export interface ComposerResourcesRequest {
  projectPath?: string;
  projectId?: string;
  provider?: string;
  model?: string;
}

/**
 * Where the request runs. It goes to the open thread's runner: a sandbox
 * thread's skills come from its sandbox, so it keeps an entry of its own;
 * every other thread reads the user's machine and shares one.
 */
function workspaceOf(layer: DataLayer): string {
  const threadId = threadContextHeaders()[THREAD_CONTEXT_HEADER];
  if (!threadId) return 'host';
  return canOpenOnHost(readThreadRow(threadId, layer)) ? 'host' : threadId;
}

/** The composer's resources, fetched unless fresh. Rejects when the request fails. */
export function fetchComposerResources(
  request: ComposerResourcesRequest,
  layer: DataLayer = getDataLayer(),
): Promise<AgentResourcesResult> {
  const { projectPath, projectId, provider, model } = request;
  return layer.queryClient.fetchQuery({
    queryKey: [
      'composer-resources',
      workspaceOf(layer),
      projectPath ?? null,
      projectId ?? null,
      provider ?? null,
      model ?? null,
    ] as const,
    queryFn: () => unwrapResult(api.listAgentResources({ ...request, phase: 'composer' })),
    staleTime: RESOURCES_STALE_MS,
  });
}
