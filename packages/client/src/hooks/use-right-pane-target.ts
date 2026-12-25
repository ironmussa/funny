import { useFocusedThreadId } from '@/hooks/use-focused-thread-id';
import { useThreadById } from '@/lib/thread-selectors';
import { useProjectStore } from '@/stores/project-store';

/**
 * The project the tools (review, files, history) should scope to: the focused
 * thread's (null for a scratch thread), else the selected project.
 *
 * Reads the thread's row, not its payload: a freshly selected grid column is
 * focused before its payload is loaded, but its row already has the project.
 */
export function useRightPaneProjectId(): string | null {
  const threadId = useFocusedThreadId();
  const thread = useThreadById(threadId);
  const selectedProjectId = useProjectStore((s) => s.selectedProjectId);
  return threadId ? thread?.projectId || null : selectedProjectId;
}
