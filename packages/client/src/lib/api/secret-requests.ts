/**
 * Secrets an agent asked its thread's owner for (openspec
 * agent-secret-requests), over tRPC. The value goes in through `answer` and no
 * call returns one.
 */
import type { AnswerSecretRequestInput } from '@funny/shared/contracts/secret-requests';

import { trpc, trpcCall } from './_trpc';

export type {
  AnswerSecretRequestInput,
  SecretRequestView,
} from '@funny/shared/contracts/secret-requests';

const procedures = trpc.secretRequests;

export const secretRequestsApi = {
  get: (threadId: string, requestId: string) =>
    trpcCall(() => procedures.get.query({ id: threadId, requestId })),
  answer: (input: AnswerSecretRequestInput) => trpcCall(() => procedures.answer.mutate(input)),
  approveDeletion: (threadId: string, requestId: string) =>
    trpcCall(() => procedures.approveDeletion.mutate({ id: threadId, requestId })),
  decline: (threadId: string, requestId: string) =>
    trpcCall(() => procedures.decline.mutate({ id: threadId, requestId })),
};
