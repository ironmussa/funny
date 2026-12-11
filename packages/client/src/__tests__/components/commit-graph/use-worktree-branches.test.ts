import { describe, expect, test } from 'bun:test';

import { projectCheckouts } from '@/components/commit-graph/use-worktree-branches';
import { linkedWorktreeBranches } from '@/data/projects/worktrees';

describe('projectCheckouts', () => {
  test('keeps the branches of linked worktrees, never the main checkout or a detached one', () => {
    const checkouts = projectCheckouts([
      { path: '/repo', branch: 'master', isMain: true },
      { path: '/wt/x', branch: 'feat/x', isMain: false },
      { path: '/wt/detached', isMain: false },
    ]);
    expect([...checkouts.branches]).toEqual(['feat/x']);
    expect([...checkouts.pathByBranch]).toEqual([['feat/x', '/wt/x']]);
    expect(checkouts.mainBranch).toBe('master');
  });
});

describe('linkedWorktreeBranches', () => {
  test('keeps the branches of linked worktrees, never the main checkout or a detached one', () => {
    const branches = linkedWorktreeBranches([
      { branch: 'master', isMain: true },
      { branch: 'feat/x', isMain: false },
      { isMain: false },
    ]);
    expect([...branches]).toEqual(['feat/x']);
  });
});
