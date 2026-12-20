import type {
  WalkthroughDocument,
  WalkthroughProgress,
  WalkthroughRecord,
} from '@funny/shared/contracts/walkthrough';

import { trpc, trpcCall } from './_trpc';

export type { WalkthroughRecord } from '@funny/shared/contracts/walkthrough';

const procedures = trpc.walkthroughs;

export const walkthroughsApi = {
  getForThread: (threadId: string) =>
    trpcCall<WalkthroughRecord | null>(() => procedures.getForThread.query({ threadId })),
  save: (threadId: string, document: WalkthroughDocument) =>
    trpcCall<WalkthroughRecord>(() => procedures.save.mutate({ threadId, document })),
  updateProgress: (threadId: string, progress: WalkthroughProgress) =>
    trpcCall<WalkthroughRecord>(() => procedures.updateProgress.mutate({ threadId, progress })),
  remove: (threadId: string) =>
    trpcCall<{ ok: true }>(() => procedures.remove.mutate({ threadId })),
};
