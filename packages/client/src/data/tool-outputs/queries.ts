import { threadsApi } from '@/lib/api/threads';

import { unwrapResult } from '../query-client';

/**
 * The whole output of a tool call the thread view holds truncated
 * (`@funny/shared/tool-output`), read on demand through
 * `threads.toolCallOutput`. The payload store keeps only the head and tail;
 * the whole text lives here, and only while a card shows it plus a short
 * `gcTime`, so a long thread does not end up holding every output.
 */

/** How long a whole output stays cached after the last card showing it unmounts. */
const TOOL_OUTPUT_GC_MS = 60_000;

export function toolCallOutputQuery(
  threadId: string,
  toolCallId: string,
  /** The output's whole length: a command that still prints has another text later. */
  outputLength: number | undefined,
) {
  return {
    queryKey: ['tool-call-output', threadId, toolCallId, outputLength] as const,
    queryFn: async (): Promise<string> => {
      const { output } = await unwrapResult(threadsApi.getToolCallOutput(threadId, toolCallId));
      return output ?? '';
    },
    // An output of the same length is the same output.
    staleTime: Infinity,
    gcTime: TOOL_OUTPUT_GC_MS,
  };
}
