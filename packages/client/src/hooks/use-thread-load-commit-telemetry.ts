import { useLayoutEffect } from 'react';

import { threadLoadCommits } from '@/lib/thread-load-commit-telemetry';

/**
 * Reports, once the conversation committed the payload of `threadId`, how long
 * after its publish to the store that was (`thread.load.commit_ms` /
 * `thread.load.paint_ms`, `lib/thread-load-commit-telemetry.ts`). A layout
 * effect of the conversation runs after its children's, so the time includes
 * the message stream's own layout work. Keyed on the messages array: only a
 * commit that carries a new payload can answer a publish.
 */
export function useThreadLoadCommitTelemetry(
  threadId: string | undefined,
  messages: readonly object[] | null | undefined,
): void {
  useLayoutEffect(() => {
    if (threadId) threadLoadCommits.committed(threadId);
  }, [threadId, messages]);
}
