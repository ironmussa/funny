import type {
  PulseIndexQuery,
  PulseMarkSeenInput,
  PulseStateResponse,
} from '@funny/shared/contracts/pulse';
import type { DomainError } from '@funny/shared/errors';
import type { ResultAsync } from 'neverthrow';

import { trpc, trpcCall } from './_trpc';

export const pulseApi = {
  state: (query?: PulseIndexQuery): ResultAsync<PulseStateResponse, DomainError> =>
    trpcCall(() => trpc.pulse.state.query(query)),

  ensureThread: (): ResultAsync<{ threadId: string }, DomainError> =>
    trpcCall(() => trpc.pulse.ensureThread.mutate()),

  markSeen: (input: PulseMarkSeenInput): ResultAsync<{ marked: number }, DomainError> =>
    trpcCall(() => trpc.pulse.markSeen.mutate(input)),

  setPaused: (paused: boolean): ResultAsync<{ paused: boolean }, DomainError> =>
    trpcCall(() => trpc.pulse.setPaused.mutate({ paused })),
};
