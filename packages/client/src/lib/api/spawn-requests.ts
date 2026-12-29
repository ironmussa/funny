/**
 * Threads an agent asked to start on another of its owner's runners (openspec
 * spawn-thread-on-another-runner), over tRPC.
 */
import { trpc, trpcCall } from './_trpc';

export type { SpawnRequestView } from '@funny/shared/contracts/spawn-requests';

const procedures = trpc.spawnRequests;

export const spawnRequestsApi = {
  get: (id: string, requestId: string) => trpcCall(() => procedures.get.query({ id, requestId })),
  approve: (id: string, requestId: string) =>
    trpcCall(() => procedures.approve.mutate({ id, requestId })),
  decline: (id: string, requestId: string) =>
    trpcCall(() => procedures.decline.mutate({ id, requestId })),
};
