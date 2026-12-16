import { useWorktreeMissing } from '@/data/worktree-state/hooks';
import { useRightPaneProjectId, useRightPaneThreadId } from '@/hooks/use-right-pane-target';
import { useThreadById } from '@/lib/thread-selectors';
import { canLoadGitHistory } from '@/lib/thread-variant';
import {
  useThreadProjectId,
  useThreadSelector,
  useThreadViewSelect,
} from '@/stores/thread-context';

/**
 * The fields that say whether a thread's checkout exists yet (a worktree
 * thread has no `worktreePath` while its worktree is being prepared), read
 * live so git reads start once setup completes.
 */
export function useThreadWorkspaceFields(threadId: string | undefined) {
  const mode = useThreadViewSelect(threadId, (t) => t?.mode);
  const worktreePath = useThreadViewSelect(threadId, (t) => t?.worktreePath);
  const runtime = useThreadViewSelect(threadId, (t) => t?.runtime);
  return { mode, worktreePath, runtime };
}

/**
 * Whose history the graph shows: the right pane's thread, or (with no thread)
 * its project, and whether that target has a git history to load at all.
 */
export function useGraphGitContext() {
  const selectedProjectId = useRightPaneProjectId();
  const effectiveThreadId = useRightPaneThreadId() || undefined;
  const projectModeId = !effectiveThreadId ? selectedProjectId : null;
  const threadProjectId = useThreadProjectId();
  const lightThread = useThreadById(effectiveThreadId);
  const threadIsScratch = useThreadSelector((t) => t?.isScratch);
  const threadBranchField = useThreadViewSelect(effectiveThreadId, (t) => t?.branch ?? null);
  const workspace = useThreadWorkspaceFields(effectiveThreadId);
  const gitThread = effectiveThreadId
    ? {
        projectId: threadProjectId ?? lightThread?.projectId ?? '',
        isScratch: threadIsScratch ?? lightThread?.isScratch,
        ...workspace,
      }
    : null;
  const hasGitContext = !!projectModeId || canLoadGitHistory(gitThread);
  // The checkout is gone (missing-worktree-state): there is no history to read.
  const worktreeMissing = useWorktreeMissing(gitThread, effectiveThreadId);

  return {
    effectiveThreadId,
    projectModeId,
    gitThread,
    threadBranchField,
    hasGitContext,
    worktreeMissing,
  };
}
