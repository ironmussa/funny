import { describe, expect, test } from 'bun:test';

import { branchSyncOf } from '@/lib/branch-state';

const sync = (hasRemoteBranch: boolean, unpushedCommitCount = 0, unpulledCommitCount = 0) =>
  branchSyncOf({ hasRemoteBranch, unpushedCommitCount, unpulledCommitCount }).state;

describe('branchSyncOf', () => {
  test.each([
    ['local-only', sync(false, 3)],
    ['synced', sync(true)],
    ['ahead', sync(true, 3)],
    ['behind', sync(true, 0, 2)],
    ['diverged', sync(true, 3, 2)],
  ])('%s', (expected, state) => {
    expect(state).toBe(expected as typeof state);
  });
});
