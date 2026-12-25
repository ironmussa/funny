import { useMemo } from 'react';

import { useThreadRowField } from '@/data/threads/hooks';
import { useWorktreeMissing } from '@/data/worktree-state/hooks';
import { useFocusedThreadId } from '@/hooks/use-focused-thread-id';
import { useRightPaneProjectId } from '@/hooks/use-right-pane-target';
import { canLoadGitHistory, isUnconfirmedThread, runsInSandbox } from '@/lib/thread-variant';
import {
  useThreadProjectId,
  useThreadSelector,
  useThreadViewSelect,
} from '@/stores/thread-context';

/**
 * The fields that say whether a thread's git can be read yet (the server does
 * not know a thread still being created, and a worktree thread has no
 * `worktreePath` while its worktree is being prepared), read live so git reads
 * start once the thread is confirmed and its setup completes.
 */
export function useThreadWorkspaceFields(threadId: string | undefined) {
  const mode = useThreadViewSelect(threadId, (t) => t?.mode);
  const worktreePath = useThreadViewSelect(threadId, (t) => t?.worktreePath);
  const runtime = useThreadViewSelect(threadId, (t) => t?.runtime);
  const optimistic = useThreadViewSelect(threadId, (t) =>
    isUnconfirmedThread(t) ? (true as const) : undefined,
  );
  return { mode, worktreePath, runtime, optimistic };
}

/** The git facts of the graph's thread (`null` in project mode). */
function useGraphGitThread(effectiveThreadId: string | undefined) {
  const threadProjectId = useThreadProjectId();
  // Two fields, not the row: a row changes on every status, cost or message
  // patch, and each change re-rendered the whole graph.
  const rowProjectId = useThreadRowField(effectiveThreadId, (t) => t?.projectId);
  const rowIsScratch = useThreadRowField(effectiveThreadId, (t) => t?.isScratch);
  const threadIsScratch = useThreadSelector((t) => t?.isScratch);
  const workspace = useThreadWorkspaceFields(effectiveThreadId);
  const { mode, worktreePath, runtime, optimistic } = workspace;
  const gitProjectId = threadProjectId ?? rowProjectId ?? '';
  const gitIsScratch = threadIsScratch ?? rowIsScratch;
  // One object per change of its fields: the graph's hooks take it as a dependency.
  return useMemo(
    () =>
      effectiveThreadId
        ? {
            projectId: gitProjectId,
            isScratch: gitIsScratch,
            mode,
            worktreePath,
            runtime,
            optimistic,
          }
        : null,
    [effectiveThreadId, gitProjectId, gitIsScratch, mode, worktreePath, runtime, optimistic],
  );
}

/**
 * Names the repository a graph reads. A project's threads share one, whatever
 * worktree they work in; a sandbox thread has a clone of its own.
 */
export function graphRepositoryKey(
  threadId: string | undefined,
  gitThread: { projectId: string; runtime?: string | null } | null,
  projectModeId: string | null,
): string {
  if (!threadId || !gitThread) return `project:${projectModeId ?? ''}`;
  return runsInSandbox(gitThread) ? `thread:${threadId}` : `project:${gitThread.projectId}`;
}

/**
 * Whose history the graph shows: the right pane's thread, or (with no thread)
 * its project, and whether that target has a git history to load at all. One
 * object per change of what it says, so it can be deferred as a whole.
 */
export function useGraphGitContext() {
  const selectedProjectId = useRightPaneProjectId();
  const effectiveThreadId = useFocusedThreadId() || undefined;
  const projectModeId = !effectiveThreadId ? selectedProjectId : null;
  const threadBranchField = useThreadViewSelect(effectiveThreadId, (t) => t?.branch ?? null);
  const gitThread = useGraphGitThread(effectiveThreadId);
  const hasGitContext = !!projectModeId || canLoadGitHistory(gitThread);
  // The thread is still being created: its history loads once the server confirms it.
  const awaitingThread = !!gitThread?.projectId && isUnconfirmedThread(gitThread);
  // The checkout is gone (missing-worktree-state): there is no history to read.
  const worktreeMissing = useWorktreeMissing(effectiveThreadId);

  const repositoryKey = graphRepositoryKey(effectiveThreadId, gitThread, projectModeId);

  return useMemo(
    () => ({
      effectiveThreadId,
      projectModeId,
      gitThread,
      threadBranchField,
      repositoryKey,
      hasGitContext,
      awaitingThread,
      /** There is a graph to show (now or once the thread exists), or why there is none. */
      showsGraph: hasGitContext || awaitingThread || worktreeMissing,
      worktreeMissing,
    }),
    [
      effectiveThreadId,
      projectModeId,
      gitThread,
      threadBranchField,
      repositoryKey,
      hasGitContext,
      awaitingThread,
      worktreeMissing,
    ],
  );
}
