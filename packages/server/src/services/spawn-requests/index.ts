/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * The process's spawn request service (openspec spawn-thread-on-another-runner)
 * on the server's database, and the timer that ends unanswered requests.
 */

import { scheduleRepeating } from '@funny/shared/async';
import { errorMessage } from '@funny/shared/errors';
import { nanoid } from 'nanoid';
import { err } from 'neverthrow';

import { db } from '../../db/index.js';
import { log } from '../../lib/logger.js';
import { getProject } from '../project-repository.js';
import { listRunnersByUser } from '../runner-manager.js';
import { generalRunnerIdsForUser, pinnedRunnerIdsForProject } from '../runner-scope.js';
import type { RunnerPorts } from '../runner-thread-launcher.js';
import { postThreadFollowUp } from '../thread-follow-ups.js';
import { createSpawnRequestsService, type SpawnRequestsDeps } from './service.js';

export type { SpawnAsk, SpawnRequestError } from './service.js';

const SWEEP_INTERVAL_MS = 60_000;

interface SpawnRequestsHost {
  ports: RunnerPorts;
  /** Injected, since the spawn service itself asks here for approvals. */
  start: SpawnRequestsDeps['start'];
}

let host: SpawnRequestsHost | null = null;

/** The runner a thread of the project would start on: a connected one first. */
async function runnerName(ownerId: string, projectId: string): Promise<string | null> {
  const [pinned, owned] = await Promise.all([
    pinnedRunnerIdsForProject(projectId, ownerId),
    listRunnersByUser(ownerId),
  ]);
  const ids = pinned ?? (await generalRunnerIdsForUser(ownerId));
  const candidates = ids.flatMap((id) => owned.filter((runner) => runner.runnerId === id));
  const chosen = candidates.find((runner) => runner.status !== 'offline') ?? candidates[0];
  return chosen?.name ?? null;
}

/** The process's spawn request service. */
export const spawnRequests = createSpawnRequestsService({
  db,
  newId: () => nanoid(),
  now: () => new Date(),
  projectName: async (projectId) => (await getProject(projectId))?.name ?? null,
  runnerName,
  start: async (ask) => (host ? host.start(ask) : err('No runner connection is available yet.')),
  async postFollowUp(ownerId, threadId, content) {
    if (!host) throw new Error('no runner is connected');
    // Never a sandbox thread: those cannot ask, so nothing has to be woken.
    const sent = await postThreadFollowUp(host.ports, ownerId, threadId, { content }, null);
    if (sent.isErr()) throw new Error(sent.error.message);
  },
});

/** Give the service its runner transport, at server start, and end old requests every minute. */
export function startSpawnRequests(deps: SpawnRequestsHost): { stop(): void } {
  host = deps;
  return scheduleRepeating(() => spawnRequests.sweep(), SWEEP_INTERVAL_MS, {
    unref: true,
    onError: (cause) =>
      log.warn('Could not end old spawn requests', {
        namespace: 'spawn-requests',
        error: errorMessage(cause),
      }),
  });
}
