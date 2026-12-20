import type {
  CodeTourDocument,
  CodeTourListItem,
  CodeTourProgress,
  CodeTourRecord,
  GenerateCodeTourInput,
  GeneratedCodeTourRun,
} from '@funny/shared/contracts/code-tour';

import { trpc, trpcCall } from './_trpc';

export type { CodeTourListItem, CodeTourRecord } from '@funny/shared/contracts/code-tour';

const procedures = trpc.codeTours;

export const codeToursApi = {
  list: (projectId?: string) =>
    trpcCall<CodeTourListItem[]>(() => procedures.list.query({ projectId })),
  getForThread: (threadId: string) =>
    trpcCall<CodeTourRecord | null>(() => procedures.getForThread.query({ threadId })),
  save: (threadId: string, document: CodeTourDocument) =>
    trpcCall<CodeTourRecord>(() => procedures.save.mutate({ threadId, document })),
  updateProgress: (threadId: string, progress: CodeTourProgress) =>
    trpcCall<CodeTourRecord>(() => procedures.updateProgress.mutate({ threadId, progress })),
  remove: (threadId: string) =>
    trpcCall<{ ok: true }>(() => procedures.remove.mutate({ threadId })),
  generate: (input: GenerateCodeTourInput) =>
    trpcCall<GeneratedCodeTourRun>(() => procedures.generate.mutate(input)),
};
