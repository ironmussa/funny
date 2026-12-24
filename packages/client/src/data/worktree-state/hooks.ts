import type { Thread } from '@funny/shared';
import type { WorktreeState } from '@funny/shared/worktree-state';
import { useEffect } from 'react';

import { isWorktreeMissing } from '@/lib/thread-variant';

import { useOpenThreadGitStatus } from '../git-status/hooks';
import { useDataQuery } from '../hooks';
import { useThreadRowField } from '../threads/hooks';
import { settleIntegratedThread } from './actions';
import { worktreeStateQuery } from './queries';

/** What the composer's place shows for the open thread. */
export interface MissingWorktreeView {
  missing: boolean;
  state: WorktreeState | undefined;
  loading: boolean;
  failed: boolean;
}

/** Whether a thread's worktree checkout is gone, from its row and git status (Changes, History). */
export function useWorktreeMissing(threadId: string | null | undefined): boolean {
  const status = useOpenThreadGitStatus(threadId ?? undefined);
  return useThreadRowField(threadId, (thread) => isWorktreeMissing(thread, status));
}

/**
 * The worktree state of the open thread (openspec `missing-worktree-state`):
 * asked only once its row or git status says the checkout is gone, and only for its
 * owner (the routes are owner-only). An `integrated` thread is asked to move
 * to done once. `undefined` while nothing is missing or the answer is pending.
 */
export function useMissingWorktreeState(
  thread:
    | Pick<Thread, 'id' | 'mode' | 'worktreePath' | 'isScratch' | 'runtime' | 'status'>
    | undefined,
  isOwner: boolean,
): MissingWorktreeView {
  const status = useOpenThreadGitStatus(thread?.id);
  const missing = !!thread && isWorktreeMissing(thread, status);
  const query = useDataQuery({
    ...worktreeStateQuery(thread?.id ?? '', thread?.worktreePath),
    enabled: missing && isOwner,
  });
  const state = missing ? query.data : undefined;
  const integrated = state?.state === 'integrated';
  const threadId = thread?.id;
  useEffect(() => {
    if (integrated && threadId) settleIntegratedThread(threadId);
  }, [integrated, threadId]);
  return { missing, state, loading: missing && isOwner && query.isPending, failed: query.isError };
}
