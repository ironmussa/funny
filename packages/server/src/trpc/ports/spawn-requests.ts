/**
 * Spawn requests on one thread (openspec spawn-thread-on-another-runner), for
 * the `spawnRequests` tRPC router. The procedure authorized the asking thread;
 * the service checks the request is that thread's and the caller's.
 */

import { failure, type ApiFailure, type SpawnRequestsPort } from '@funny/api';

import { spawnRequests, type SpawnRequestError } from '../../services/spawn-requests/index.js';

const STATUS = {
  'not-found': 404,
  limited: 429,
  conflict: 409,
  'not-started': 502,
} as const satisfies Record<SpawnRequestError['kind'], number>;

const toFailure = (error: SpawnRequestError): ApiFailure =>
  failure(STATUS[error.kind], error.message);

export const spawnRequestsPort: SpawnRequestsPort = {
  async get(userId, threadId, requestId) {
    return (await spawnRequests.get(userId, threadId, requestId)).mapErr(toFailure);
  },
  async approve(userId, threadId, requestId) {
    return (await spawnRequests.approve(userId, threadId, requestId)).mapErr(toFailure);
  },
  async decline(userId, threadId, requestId) {
    return (await spawnRequests.decline(userId, threadId, requestId)).mapErr(toFailure);
  },
};
