import { trpc, trpcCall } from './_trpc';

export type { ThreadSandboxSummary } from '@funny/shared/contracts/sandboxes';

/** The user's thread sandboxes that exist at a provider (thread-sandboxes). */
export const sandboxesApi = {
  listSandboxes: () => trpcCall(() => trpc.sandboxes.list.query()),
};
