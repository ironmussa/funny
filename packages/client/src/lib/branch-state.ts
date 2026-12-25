import type { GitStatusInfo } from '@funny/shared';
import type { TFunction } from 'i18next';

import type { GraphBranchSummary } from '@/lib/graph-refs';

/** How a branch here compares with its copy on origin. */
export type BranchSync = Pick<GraphBranchSummary, 'state' | 'ahead' | 'behind'>;

/** A thread's branch compared with origin, from the thread's git status. */
export function branchSyncOf(
  status: Pick<GitStatusInfo, 'hasRemoteBranch' | 'unpushedCommitCount' | 'unpulledCommitCount'>,
): BranchSync {
  const ahead = status.unpushedCommitCount;
  const behind = status.unpulledCommitCount;
  if (!status.hasRemoteBranch) return { state: 'local-only', ahead, behind };
  if (ahead > 0 && behind > 0) return { state: 'diverged', ahead, behind };
  if (ahead > 0) return { state: 'ahead', ahead, behind };
  return { state: behind > 0 ? 'behind' : 'synced', ahead, behind };
}

/** A branch's state in words: the same in the History graph and in a thread row's card. */
export function branchStateLabel(t: TFunction, { state, ahead, behind }: BranchSync): string {
  switch (state) {
    case 'synced':
      return t('graph.branchStateSynced', 'Synced');
    case 'ahead':
      return t('graph.branchStateAhead', { count: ahead, defaultValue: `Ahead ${ahead}` });
    case 'behind':
      return t('graph.branchStateBehind', { count: behind, defaultValue: `Behind ${behind}` });
    case 'diverged':
      return t('graph.branchStateDiverged', {
        ahead,
        behind,
        defaultValue: `Diverged ${ahead}/${behind}`,
      });
    case 'local-only':
      return t('graph.branchStateLocalOnly', 'Local only');
    case 'remote-only':
      return t('graph.branchStateRemoteOnly', 'Remote only');
  }
}
