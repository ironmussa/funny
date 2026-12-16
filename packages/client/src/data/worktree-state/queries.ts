import type { WorktreeState } from '@funny/shared/worktree-state';

import { api } from '@/lib/api';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';

/**
 * The worktree state of a thread whose checkout is gone (openspec
 * `missing-worktree-state`), read from the runner when asked. Keyed by the
 * thread's worktree path, so a thread moved to another checkout asks again.
 * React reads it through `hooks.ts`; the actions write their answer here.
 */

function worktreeStateKey(threadId: string, worktreePath: string | null | undefined) {
  return ['worktree-state', threadId, worktreePath ?? ''] as const;
}

/** How long an answer is reused: the repository changes only through git, rarely. */
const WORKTREE_STATE_FRESH_MS = 30_000;

export function worktreeStateQuery(threadId: string, worktreePath: string | null | undefined) {
  return {
    queryKey: worktreeStateKey(threadId, worktreePath),
    queryFn: (): Promise<WorktreeState> => unwrapResult(api.getWorktreeState(threadId)),
    staleTime: WORKTREE_STATE_FRESH_MS,
  };
}

/** Record an action's answer as the thread's state. */
export function writeWorktreeState(
  threadId: string,
  state: WorktreeState,
  layer: DataLayer = getDataLayer(),
): void {
  if (layer.disposed) return;
  layer.queryClient.setQueryData(worktreeStateKey(threadId, state.worktreePath), state);
}
