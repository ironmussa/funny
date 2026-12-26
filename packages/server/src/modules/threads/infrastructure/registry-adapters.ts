/**
 * Persistence-facing adapters: the project access decision, the central thread
 * registry (DB) and the in-memory thread→runner routing cache.
 */

import { projectRole } from '../../../lib/server-authorizer.js';
import { decideProjectAccess } from '../../../middleware/project-access.js';
import * as runnerResolver from '../../../services/runner-resolver.js';
import * as threadRegistry from '../../../services/thread-registry.js';
import type {
  ProjectAccessPort,
  ThreadRegistryPort,
  ThreadRoutingCachePort,
} from '../application/ports.js';

export const projectAccessAdapter: ProjectAccessPort = {
  refusalToStart: (actor, projectId) =>
    decideProjectAccess(
      projectRole,
      'steer',
      projectId,
      actor.userId,
      'You cannot create threads in this project',
    ),
};

export const threadRegistryAdapter: ThreadRegistryPort = {
  register: (entry) => threadRegistry.registerThread({ ...entry }),
};

export const threadRoutingCacheAdapter: ThreadRoutingCachePort = {
  remember: (threadId, userId, runnerId, policyVersion) =>
    runnerResolver.cacheThreadRunner(threadId, userId, runnerId, policyVersion),
};
