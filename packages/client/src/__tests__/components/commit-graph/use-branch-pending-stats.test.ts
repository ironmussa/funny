import { describe, expect, test } from 'bun:test';

import { pendingBranches } from '@/components/commit-graph/use-branch-pending-stats';
import type { GraphBranchSummary } from '@/lib/graph-refs';

function summary(
  branch: string,
  state: GraphBranchSummary['state'],
  localRef: string | undefined = branch,
): GraphBranchSummary {
  return {
    branch,
    localRef,
    isCurrent: false,
    ahead: 0,
    behind: 0,
    state,
    primaryAction: 'none',
  };
}

describe('pendingBranches', () => {
  test('keeps local branches with commits not on origin, sorted', () => {
    expect(
      pendingBranches([
        summary('z-ahead', 'ahead'),
        summary('synced', 'synced'),
        summary('behind', 'behind'),
        summary('a-local', 'local-only'),
        summary('m-diverged', 'diverged'),
        summary('remote', 'remote-only', undefined),
      ]),
    ).toEqual(['a-local', 'm-diverged', 'z-ahead']);
  });
});
