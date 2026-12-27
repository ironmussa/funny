import type { TFunction } from 'i18next';

import type { GraphBranchSummary } from '@/lib/graph-refs';

/** How a branch here compares with its copy on origin. */
export type BranchSync = Pick<GraphBranchSummary, 'state' | 'ahead' | 'behind'>;

/** A branch's state in words, in the History graph. */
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
