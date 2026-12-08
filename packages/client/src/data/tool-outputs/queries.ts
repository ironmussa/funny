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
export const TOOL_OUTPUT_GC_MS = 60_000;

export function toolCallOutputQuery(threadId: string, toolCallId: string) {
  return {
    queryKey: ['tool-call-output', threadId, toolCallId] as const,
    queryFn: async (): Promise<string> => {
      const { output } = await unwrapResult(threadsApi.getToolCallOutput(threadId, toolCallId));
      return output ?? '';
    },
    // A finished call's output does not change.
    staleTime: Infinity,
    gcTime: TOOL_OUTPUT_GC_MS,
  };
}
