import { describe, expect, test } from 'bun:test';

import { laneBranchesChange } from '@/components/factory-board/LaneBranchesEditor';

describe('laneBranchesChange', () => {
  test('sends only the branches that changed', () => {
    const lane = { baseBranch: null, finishBranch: null };
    expect(laneBranchesChange(lane, '', 'qa')).toEqual({ finishBranch: 'qa' });
    expect(laneBranchesChange(lane, ' qa ', '')).toEqual({ baseBranch: 'qa' });
    expect(laneBranchesChange(lane, '', '')).toEqual({});
  });

  test('empty clears a branch the lane had, back to the factory setting', () => {
    const lane = { baseBranch: 'qa', finishBranch: 'qa' };
    expect(laneBranchesChange(lane, 'qa', '')).toEqual({ finishBranch: '' });
  });
});
