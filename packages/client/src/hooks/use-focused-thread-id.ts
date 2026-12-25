import { useActiveThreadId } from '@/hooks/use-active-thread-id';
import { useGridOpen } from '@/hooks/use-grid-open';
import { resolveFocusedThreadId } from '@/lib/thread-focus';
import { useUIStore } from '@/stores/ui-store';

/**
 * The focused thread: the one the tools, the terminal, the title and the
 * sidebar highlight follow. Null when no thread is open, never the last one
 * visited. Code outside React reads `focusedThreadId()` (`lib/thread-focus.ts`).
 */
export function useFocusedThreadId(): string | null {
  const threadId = useActiveThreadId();
  const grid = useGridOpen();
  const gridSelectedThreadId = useUIStore((s) => s.gridSelectedThreadId);
  return resolveFocusedThreadId({ threadId, grid }, gridSelectedThreadId);
}
