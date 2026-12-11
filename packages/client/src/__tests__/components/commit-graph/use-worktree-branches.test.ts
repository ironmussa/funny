import { describe, expect, test } from 'bun:test';

import { linkedWorktreeBranches } from '@/data/projects/worktrees';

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
